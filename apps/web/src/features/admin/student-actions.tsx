"use client";

import { useMutation } from "@tanstack/react-query";
import { Ban, CircleCheck, MonitorSmartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";

export function StudentActions({
  id,
  name,
  blocked,
}: {
  id: string;
  name: string;
  blocked: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const path = { params: { path: { student_id: id } } };

  const done = (message: string) => {
    setOpen(false);
    setNotice(message);
    router.refresh();
  };

  const block = useMutation({
    mutationFn: () =>
      unwrap(api.POST("/api/v1/admin/students/{student_id}/block", { ...path, body: {} })),
    onSuccess: () => done(`${name} is blocked and has been signed out everywhere.`),
  });
  const unblock = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/admin/students/{student_id}/unblock", path)),
    onSuccess: () => done(`${name} can sign in again.`),
  });
  const devices = useMutation({
    mutationFn: () => unwrap(api.DELETE("/api/v1/admin/students/{student_id}/devices", path)),
    onSuccess: () => done("Devices reset. The student can sign in on a new device."),
  });

  const failure = [block.error, unblock.error, devices.error].find((e) => e instanceof ApiError);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Access</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {notice ? <Alert tone="success">{notice}</Alert> : null}
        {failure ? <Alert tone="danger">{failure.message}</Alert> : null}
        <div className="flex flex-wrap gap-2">
          {blocked ? (
            <Button loading={unblock.isPending} onClick={() => unblock.mutate()}>
              <CircleCheck aria-hidden="true" />
              Unblock
            </Button>
          ) : (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button variant="danger">
                  <Ban aria-hidden="true" />
                  Block student
                </Button>
              </DialogTrigger>
              <DialogContent
                title={`Block ${name}?`}
                description="They are signed out at once and cannot sign in until you unblock them. Their data is kept."
              >
                <div className="flex justify-end gap-2">
                  <DialogClose asChild>
                    <Button variant="secondary">Cancel</Button>
                  </DialogClose>
                  <Button variant="danger" loading={block.isPending} onClick={() => block.mutate()}>
                    Block
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          )}
          <Button variant="secondary" loading={devices.isPending} onClick={() => devices.mutate()}>
            <MonitorSmartphone aria-hidden="true" />
            Reset devices
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}
