import { ArrowLeft } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";

import { bankHref, type BankTab } from "./data";

export function BackToBank({ tab }: { tab: BankTab }) {
  return (
    <Button asChild variant="secondary">
      <Link href={bankHref(tab)}>
        <ArrowLeft aria-hidden="true" />
        Question bank
      </Link>
    </Button>
  );
}
