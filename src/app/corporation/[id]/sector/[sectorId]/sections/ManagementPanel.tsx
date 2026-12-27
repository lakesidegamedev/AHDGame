import { DenseSection } from "@/components/corporation/dense/DenseKit";

interface ManagementPanelProps {
  children: React.ReactNode;
}

export default function ManagementPanel({ children }: ManagementPanelProps) {
  return (
    <DenseSection
      title="Sector administration"
      meta="Identity, ownership, and irreversible actions"
    >
      <div className="space-y-4 pt-1">{children}</div>
    </DenseSection>
  );
}
