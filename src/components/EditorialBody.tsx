// Editorial prose stays text. Only an exact, standalone final Steam citation
// for this game's existing identity can become an outbound link.
export default function EditorialBody({ content, steamAppId }: {
  content: string;
  steamAppId?: number | null;
}) {
  const end = content.trimEnd();
  const split = end.lastIndexOf('\n');
  const url = end.slice(split + 1);
  const citation = /^https:\/\/store\.steampowered\.com\/app\/([1-9][0-9]{0,9})\/(?:[a-zA-Z0-9_-]+\/)?$/.exec(url);
  const linked = split > 0 && citation && Number.isSafeInteger(steamAppId) &&
    steamAppId === Number(citation[1]);
  return (
    <div className="text-secondary text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
      {linked ? end.slice(0, split).trimEnd() : content}
      {linked && (
        <a href={url} target="_blank" rel="noopener noreferrer"
          className="mt-2 flex min-h-11 w-fit items-center text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2">
          Steam store and player reviews
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )}
    </div>
  );
}
