import { Eye, EyeOff } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function PublishBadge({
  published,
  labels = ["Published", "Draft"],
}: {
  published: boolean;
  labels?: [string, string];
}) {
  return (
    <Badge tone={published ? "success" : "neutral"}>{published ? labels[0] : labels[1]}</Badge>
  );
}

/** Publish / Unpublish as one button. `name` makes the label unique for screen readers. */
export function PublishButton({
  published,
  name,
  onToggle,
  disabled,
  labels = ["Publish", "Unpublish"],
}: {
  published: boolean;
  name: string;
  onToggle: (next: boolean) => void;
  disabled?: boolean;
  labels?: [string, string];
}) {
  const label = published ? labels[1] : labels[0];
  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={disabled}
      aria-label={`${label} ${name}`}
      onClick={() => onToggle(!published)}
    >
      {published ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      {label}
    </Button>
  );
}
