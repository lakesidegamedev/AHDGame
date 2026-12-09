import { withAdminRoute } from "@/lib/api/withAdminAuth";
import {
  readFeatureGates,
  changeFeatureGate,
} from "@/lib/api/commands/admin/feature-gates/handlers";
export {
  FEATURE_GATE_BOOLEAN_KEYS,
  FEATURE_GATE_DEFAULT_ON,
  FEATURE_GATE_VERSION_SYSTEMS,
} from "@/lib/api/commands/admin/feature-gates/handlers";

export const GET = withAdminRoute(async () => readFeatureGates());
export const POST = withAdminRoute(async (auth, request: Request) =>
  changeFeatureGate(request, auth.admin.username)
);
