import Link from "next/link";

import { Button } from "@/components/ui/button";
import { LoadProblem } from "@/components/ui/state";

export default function NotFound() {
  return (
    <main id="main" className="flex min-h-dvh items-center justify-center">
      <LoadProblem
        kind="not_found"
        what="page"
        action={
          <Button asChild>
            <Link href="/">Go home</Link>
          </Button>
        }
      />
    </main>
  );
}
