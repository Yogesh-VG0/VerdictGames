import { isReviewedEdition, matchesReviewedEdition } from "./shared-curated-candidates.mjs";
import { createHash } from "node:crypto";
import { EDITORIAL_GAME_COLUMNS, editorialExclusion } from "../../src/lib/utils/editorial-eligibility.mjs";

export const SYSTEM_LIST_MANAGER = "system-curated-lists";
const SYSTEM_LIST_SEED_VERSION = 3;
const SYSTEM_CURATOR = "editorial";

export function buildSeedHash(seed, gameIds, seedVersion = SYSTEM_LIST_SEED_VERSION) {
  return createHash("sha256")
    .update(JSON.stringify({
      slug: seed.slug,
      title: seed.title,
      previewText: seed.previewText,
      bodyText: seed.bodyText,
      tags: seed.tags,
      gameIds,
      seedVersion,
    }))
    .digest("hex");
}

export function publishManagedList(sql, blueprint, { previewText, bodyText, coverImage, seedHash, constrainedIds,
  preview = false, hosted = false, reviewed, expectedItemIds }) {
  if (!constrainedIds.length || new Set(constrainedIds).size !== constrainedIds.length) {
    throw new Error("Curated replacement requires a nonempty, unique set");
  }
  const publish = async tx => {
    if (hosted) {
      await tx`SET LOCAL lock_timeout='250ms'`;
      await tx`SET LOCAL statement_timeout='1200ms'`;
      await tx`SET LOCAL transaction_timeout='4500ms'`;
      if (constrainedIds.length > 16) throw new Error("Expected at most sixteen managed placements");
      if (!preview) await tx`SELECT id FROM public.games WHERE id = ANY(${constrainedIds}::uuid[]) ORDER BY id FOR SHARE`;
      await tx`SET LOCAL ROLE anon`;
      const edition = isReviewedEdition(blueprint.slug);
      const visible = reviewed || edition ? await tx`SELECT ${tx(EDITORIAL_GAME_COLUMNS.split(","))}, igdb_id, is_adult
        FROM public.games WHERE id = ANY(${constrainedIds}::uuid[])`
        : await tx`SELECT id FROM public.games WHERE id = ANY(${constrainedIds}::uuid[])`;
      await tx`RESET ROLE`;
      if (visible.length !== constrainedIds.length) return "preserved";
      if (edition) {
        // Recheck the locked rows under public visibility, including order,
        // provider identity and eligibility at the moment of publication.
        const byId = new Map(visible.map(row => [row.id, row]));
        if (reviewed || !expectedItemIds || visible.some(row => row.is_adult !== false || editorialExclusion(blueprint.slug, row)) ||
            !matchesReviewedEdition(blueprint.slug, constrainedIds.map(id => byId.get(id)), expectedItemIds)) return "preserved";
      }
      if (reviewed && visible.some(row => row.is_adult || reviewed.get(row.slug) !== Number(row.igdb_id) ||
        editorialExclusion(blueprint.slug, row))) return "preserved";
    }
    const lock = preview ? tx`` : tx`FOR UPDATE`;
    const [existingList] = await tx`
      SELECT id, title, slug, description, preview_text, body_text, tags, seed_hash, seed_version,
        is_system_managed, is_public, owner_id, managed_by, system_key,
        updated_at <= last_seeded_at AS untouched
      FROM public.lists WHERE slug = ${blueprint.slug} ${lock}
    `;
    if (existingList) {
      if (!existingList.is_system_managed || !existingList.is_public || existingList.owner_id ||
          existingList.managed_by !== SYSTEM_LIST_MANAGER || existingList.system_key !== blueprint.slug ||
          !existingList.untouched || !existingList.seed_hash ||
          existingList.description !== existingList.body_text) return "preserved";
      const current = await tx`SELECT game_id, position FROM public.list_items WHERE list_id = ${existingList.id}
        ORDER BY position, id ${lock}`;
      if (expectedItemIds && (expectedItemIds.length !== current.length ||
          current.some((item, index) => item.game_id !== expectedItemIds[index]))) return "preserved";
      const currentHash = buildSeedHash({
        slug: existingList.slug, title: existingList.title, previewText: existingList.preview_text,
        bodyText: existingList.body_text, tags: existingList.tags,
      }, current.map(row => row.game_id), existingList.seed_version);
      if (currentHash !== existingList.seed_hash) return "preserved";
      if (reviewed) {
        const existingIds = current.map(row => row.game_id);
        const additions = constrainedIds.filter(id => !existingIds.includes(id));
        if (!additions.length) return "unchanged";
        if (existingIds.length + additions.length > 16) return "preserved";
        if (preview) return "would-update";
        const lastPosition = Math.max(0, ...current.map(row => row.position));
        const nextHash = buildSeedHash({
          slug: existingList.slug, title: existingList.title, previewText: existingList.preview_text,
          bodyText: existingList.body_text, tags: existingList.tags,
        }, [...existingIds, ...additions], existingList.seed_version);
        const rows = additions.map((id, i) => ({ list_id: existingList.id, game_id: id, position: lastPosition + i + 1 }));
        await tx`INSERT INTO public.list_items ${tx(rows)}`;
        await tx`UPDATE public.lists SET seed_hash=${nextHash},last_seeded_at=now(),updated_at=now() WHERE id=${existingList.id}`;
        return "updated";
      }
      if (currentHash === seedHash) return "unchanged";
    }
    if (!existingList && expectedItemIds?.length) return "preserved";
    if (reviewed) return "preserved";
    if (preview) return existingList ? "would-update" : "would-create";
    let listId;
    if (existingList) {
      await tx`
        UPDATE lists SET
          title = ${blueprint.title},
          description = ${bodyText},
          preview_text = ${previewText},
          body_text = ${bodyText},
          cover_image = ${coverImage},
          curated_by = ${SYSTEM_CURATOR},
          tags = ${blueprint.tags},
          is_system_managed = true,
          system_key = ${blueprint.slug},
          managed_by = ${SYSTEM_LIST_MANAGER},
          seed_version = ${SYSTEM_LIST_SEED_VERSION},
          seed_hash = ${seedHash},
          last_seeded_at = NOW(),
          updated_at = NOW()
        WHERE id = ${existingList.id}
      `;
      listId = existingList.id;
      console.log(`  ↺ Updated existing list (${listId})`);

    } else {
      const [newList] = await tx`
        INSERT INTO lists (
          slug,
          title,
          description,
          preview_text,
          body_text,
          cover_image,
          curated_by,
          tags,
          is_public,
          is_system_managed,
          system_key,
          managed_by,
          seed_version,
          seed_hash,
          last_seeded_at,
          created_at,
          updated_at
        )
        VALUES (
          ${blueprint.slug},
          ${blueprint.title},
          ${bodyText},
          ${previewText},
          ${bodyText},
          ${coverImage},
          ${SYSTEM_CURATOR},
          ${blueprint.tags},
          true,
          true,
          ${blueprint.slug},
          ${SYSTEM_LIST_MANAGER},
          ${SYSTEM_LIST_SEED_VERSION},
          ${seedHash},
          NOW(),
          NOW(),
          NOW()
        )
        RETURNING id
      `;
      listId = newList.id;
      console.log(`  + Created new list (${listId})`);

    }

    await tx`DELETE FROM public.list_items WHERE list_id = ${listId} AND game_id <> ALL(${constrainedIds}::uuid[])`;
    const items = constrainedIds.map((id, i) => ({ list_id: listId, game_id: id, position: i + 1 }));
    await tx`INSERT INTO public.list_items ${tx(items)} ON CONFLICT (list_id, game_id) DO UPDATE
      SET position = excluded.position WHERE public.list_items.position IS DISTINCT FROM excluded.position`;
    return existingList ? "updated" : "created";
  };
  return preview ? sql.begin("read only", publish) : sql.begin(publish);
}
