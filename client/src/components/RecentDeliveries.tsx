import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import type { Delivery } from "@/lib/api";

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function RecentDeliveries() {
  const { data: deliveries, isLoading, refetch, isFetching } = useQuery<Delivery[]>({
    queryKey: ["/api/deliveries"],
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Recent Deliveries</CardTitle>
          <CardDescription>The last documents emailed to your devices</CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
          Refresh
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : !deliveries?.length ? (
          <p className="text-sm text-muted-foreground">
            Nothing yet. Email a PDF, EPUB or a newsletter to one of your delivery addresses.
          </p>
        ) : (
          <ul className="divide-y">
            {deliveries.map((d) => (
              <li key={d.id} className="py-3 flex items-start gap-3">
                {d.status === "delivered" ? (
                  <CheckCircle2 className="h-4 w-4 mt-0.5 text-green-600 shrink-0" aria-label="Delivered" />
                ) : (
                  <XCircle className="h-4 w-4 mt-0.5 text-destructive shrink-0" aria-label="Failed" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate">{d.filename}</p>
                  <p className="text-xs text-muted-foreground">
                    {new Date(d.createdAt).toLocaleString()} · {formatSize(d.sizeBytes)} · {d.emailId}
                  </p>
                  {d.error && <p className="text-xs text-destructive mt-1">{d.error}</p>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
