"use client";

import { MessageCircle } from "lucide-react";
import Link from "next/link";

import { EmptyState, Loaded, PageHeader, Section, Status } from "@/components/atlas/ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EMPTY, ago, short } from "@/lib/format";
import { useApi } from "@/lib/use-api";
import type { Overview, Page, SocialCall, SocialPost } from "@/lib/types";

export default function SocialPage() {
  const feed = useApi<Page<SocialPost>>("/api/v1/social/feed?page_size=50", 15000);
  const calls = useApi<Page<SocialCall>>("/api/v1/social/calls?page_size=50", 15000, ["social"]);
  const status = useApi<Overview>("/api/v1/system/status", 30000);
  const x = status.data?.providers.find((provider) => provider.id === "x");

  return (
    <>
      <PageHeader
        icon={MessageCircle}
        title="X Intelligence"
        description="Posts from X and the contract-address calls extracted from them. A ticker alone never becomes a call."
        actions={
          <Link href="/settings#social" className="text-sm underline underline-offset-2">
            Manage monitored accounts
          </Link>
        }
      />
      {x ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>X provider</span>
          <Status value={x.status} />
          <span className="text-muted-foreground">{x.detail}</span>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-6 [&>*]:min-w-0 xl:grid-cols-2">
        <Section title="Call history" description="Contract addresses mentioned in stored posts.">
          <Loaded resource={calls}>
            {(page) =>
              page.items.length === 0 ? (
                <EmptyState title="No calls extracted">{page.detail}</EmptyState>
              ) : (
                <Table>
                  <caption className="sr-only">Social calls</caption>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Mint</TableHead>
                      <TableHead>Evidence</TableHead>
                      <TableHead>Called</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {page.items.map((call, index) => (
                      <TableRow key={`${call.mint}-${index}`}>
                        <TableCell>
                          <Link href={`/tokens?mint=${call.mint ?? ""}`} className="font-mono hover:underline">
                            {short(call.mint)}
                          </Link>
                        </TableCell>
                        <TableCell className="max-w-xs whitespace-normal text-xs">{call.evidence ?? EMPTY}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{ago(call.called_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )
            }
          </Loaded>
        </Section>
        <Section title="Live social feed">
          <Loaded resource={feed}>
            {(page) =>
              page.items.length === 0 ? (
                <EmptyState title="No posts stored">{page.detail}</EmptyState>
              ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                  {page.items.map((post) => (
                    <li key={post.external_id} className="flex flex-col gap-1 p-3 text-sm">
                      <p className="whitespace-pre-wrap break-words">{post.text}</p>
                      <span className="text-xs text-muted-foreground">{ago(post.published_at ?? post.retrieved_at)}</span>
                    </li>
                  ))}
                </ul>
              )
            }
          </Loaded>
        </Section>
      </div>
      <p className="text-xs text-muted-foreground">
        Trending calls, narrative tracking, and sentiment need a steady post stream; they stay empty without X credentials.
      </p>
    </>
  );
}
