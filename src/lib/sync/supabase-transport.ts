import type { SupabaseClient } from "@supabase/supabase-js";
import type { SyncEntity } from "@/lib/domain/types";
import type { PushOp, PushResult, SyncTransport } from "@/lib/sync/engine";
import type { Row } from "@/lib/sync/mapping";

/** 透過 Supabase RPC（sync_push / sync_pull，受 RLS 保護）傳輸 */
export function supabaseTransport(client: SupabaseClient): SyncTransport {
  return {
    async push(ops: PushOp[]): Promise<PushResult[]> {
      const { data, error } = await client.rpc("sync_push", { p_ops: ops });
      if (error) throw new Error(error.message);
      return (data ?? []) as PushResult[];
    },
    async pull(entity: SyncEntity, after: number, limit: number): Promise<Row[]> {
      const { data, error } = await client.rpc("sync_pull", { p_entity: entity, p_after: after, p_limit: limit });
      if (error) throw new Error(error.message);
      return (data ?? []) as Row[];
    },
  };
}
