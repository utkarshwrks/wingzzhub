import Image from "next/image";

import { cn } from "@/lib/utils";

export function Logo({
  size = 36,
  withName = true,
  className,
}: {
  size?: number;
  withName?: boolean;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <Image src="/logo.png" alt="" width={size} height={size} priority className="rounded-full" />
      {withName ? (
        <span className="text-lg font-bold tracking-tight">
          WINGZ<span className="text-accent">Hub</span>
        </span>
      ) : null}
    </span>
  );
}
