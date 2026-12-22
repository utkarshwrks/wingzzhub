"use client";

import { KeyRound, LogOut } from "lucide-react";
import Link from "next/link";

import { Avatar } from "@/components/ui/avatar";
import {
  Dropdown,
  DropdownContent,
  DropdownItem,
  DropdownLabel,
  DropdownSeparator,
  DropdownTrigger,
} from "@/components/ui/dropdown";
import { signOutAction } from "@/lib/auth/actions";

export function UserMenu({ name, email }: { name: string; email: string }) {
  return (
    <Dropdown>
      <DropdownTrigger className="tap-target inline-flex items-center justify-center rounded-full">
        <Avatar name={name} />
        <span className="sr-only">Account menu for {name}</span>
      </DropdownTrigger>
      <DropdownContent>
        <DropdownLabel>
          <span className="block font-semibold">{name}</span>
          <span className="text-muted block truncate">{email}</span>
        </DropdownLabel>
        <DropdownSeparator />
        <DropdownItem asChild>
          <Link href="/change-password">
            <KeyRound aria-hidden="true" />
            Change password
          </Link>
        </DropdownItem>
        <DropdownItem onSelect={() => void signOutAction()}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}
