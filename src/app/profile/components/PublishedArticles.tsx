import Link from "next/link";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { SectionHeader } from "./ProfileMeters";

export function PublishedArticles({
  authorId,
  articles,
}: {
  authorId: string;
  articles: readonly {
    id: string;
    title: string | null;
    content: string;
    publisher?: { id: string; name: string };
    createdAt: string;
  }[];
}) {
  return (
    <section aria-label="Published articles">
      <SectionHeader>Published articles</SectionHeader>
      {articles.length === 0 ? (
        <p className="text-body-sm text-muted">No published articles yet.</p>
      ) : (
        <ul className="divide-y divide-card-border border-y border-card-border">
          {articles.map((article) => (
            <li key={article.id} className="py-3">
              <Link
                href={`/news/post/${article.id}`}
                className="block text-body font-medium text-foreground hover:text-primary"
              >
                {article.title ??
                  (article.content.length > 120
                    ? `${article.content.slice(0, 120).trimEnd()}…`
                    : article.content)}
              </Link>
              {article.publisher && (
                <Link
                  href={`/corporation/${article.publisher.id}`}
                  className="mr-2 text-body-sm font-medium text-primary hover:underline"
                >
                  {article.publisher.name}
                </Link>
              )}
              <GameMonthTime className="text-body-sm text-muted" value={article.createdAt} />
            </li>
          ))}
        </ul>
      )}
      <Link
        href={`/news?author=${encodeURIComponent(authorId)}`}
        className="mt-3 inline-block text-body-sm font-medium text-primary hover:underline"
      >
        View all articles
      </Link>
    </section>
  );
}
