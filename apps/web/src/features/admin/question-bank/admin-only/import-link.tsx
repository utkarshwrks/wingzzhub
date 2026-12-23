import { Upload } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";

/** The link to the import page. Importing is for admins; the page and the API refuse anyone else. */
export function ImportLink() {
  return (
    <Button asChild variant="secondary">
      <Link href="/admin/question-bank/import">
        <Upload aria-hidden="true" />
        Import
      </Link>
    </Button>
  );
}
