import { test } from "node:test";
import assert from "node:assert/strict";
import { storeReleases } from "../../../src/lib/utils/store-release-history.mjs";
import { verifyPublicPreparedPage } from "./publish-dirty-catalogue.mjs";

test("prepared cards admit only reviewed release milestones and attributable Steam counts", () => {
  const row = storeReleases.find(x => x.early && x.full);
  const card = { id: row.id, slug: row.slug, steamAppId: row.app, steamReviewCount: 42,
    originalEarlyAccessDay: row.early, releaseDate: row.full };
  const verify = item => verifyPublicPreparedPage(JSON.stringify({success:true,data:{items:[item]}}), new Set([item.id]));
  verify(card);
  verify({id:"fixture",steamAppId:1234,steamReviewCount:1});
  verify({id:"fixture"});
  for (const change of [{id:"another-edition"},{slug:"another-edition"},{releaseDate:row.early},
    {originalEarlyAccessDay:"2020-02-30"},{steamAppId:999999999},{steamReviewCount:"42"},
    {steamReviewCount:1.5},{steamReviewCount:-1},{steamReviewCount:0},{steamReviewCount:[42]},
    {email:"test@example.invalid"},{accountId:"private"}]) {
    assert.throws(() => verify({...card,...change}), /nonpublic/);
  }
  assert.throws(() => verify({id:"fixture",steamReviewCount:1}), /nonpublic/);
});
