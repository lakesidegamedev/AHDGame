import type { Collection, Document } from "mongodb";
import type { CabinetDirective } from "@/lib/cabinet/directives/store";
import type { CollectionSource } from "./source";

export function cabinetDirectivesCollection<TSchema extends Document = CabinetDirective>(
  db: CollectionSource
): Collection<TSchema> {
  return db.collection<TSchema>("cabinetDirectives");
}
