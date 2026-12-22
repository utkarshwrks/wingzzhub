"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MonitorSmartphone } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState, Skeleton } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";

import { errorMessage, formatDateTime } from "../format";
import { adminKeys, type Schemas } from "../queries";

type Device = Schemas["StudentDevice"];

const COLUMNS: Column<Device>[] = [
  {
    id: "label",
    header: "Device",
    primary: true,
    cell: (d) => (
      <span className="flex flex-wrap items-center gap-2">
        {d.label || "Unnamed device"}
        {d.is_current ? <Badge tone="success">Current</Badge> : null}
      </span>
    ),
  },
  { id: "last", header: "Last seen", cell: (d) => formatDateTime(d.last_seen_at) },
  { id: "first", header: "First seen", cell: (d) => formatDateTime(d.first_seen_at) },
];

/** The devices a student has signed in from: remove one, or forget them all. */
export function DevicesCard({ studentId, name }: { studentId: string; name: string }) {
  const toast = useToast();
  const client = useQueryClient();
  const path = { student_id: studentId };

  const devices = useQuery({
    queryKey: adminKeys.devices(studentId),
    queryFn: () =>
      unwrap(api.GET("/api/v1/admin/students/{student_id}/devices", { params: { path } })),
  });
  const refresh = () => client.invalidateQueries({ queryKey: adminKeys.devices(studentId) });

  const removeOne = useMutation({
    mutationFn: (deviceId: string) =>
      unwrap(
        api.DELETE("/api/v1/admin/students/{student_id}/devices/{device_id}", {
          params: { path: { ...path, device_id: deviceId } },
        }),
      ),
    onSuccess: () => {
      toast.success("Device removed.");
      return refresh();
    },
  });
  const removeAll = useMutation({
    mutationFn: () =>
      unwrap(api.DELETE("/api/v1/admin/students/{student_id}/devices", { params: { path } })),
    onSuccess: () => {
      toast.success(`All devices forgotten. ${name} can sign in on a new device.`);
      return refresh();
    },
  });
  const failure = removeOne.error ?? removeAll.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Devices</CardTitle>
        {devices.data && devices.data.length > 0 ? (
          <ConfirmButton
            size="sm"
            variant="secondary"
            title={`Forget all devices of ${name}?`}
            description="Every device is removed from this student. The next device they sign in on is registered as new. Use this when a student has changed phone or cannot get in."
            confirmLabel="Forget all devices"
            onConfirm={() => {
              removeOne.reset();
              return removeAll.mutateAsync().catch(() => undefined);
            }}
          >
            Reset all
          </ConfirmButton>
        ) : null}
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        <p className="text-muted text-sm">
          A student can use WINGZHub on up to two devices, one at a time. The device marked current
          is the one in use.
        </p>
        {failure ? <Alert tone="danger">{errorMessage(failure)}</Alert> : null}
        <QueryState
          query={devices}
          what="list of devices"
          loading={<Skeleton className="h-16 w-full" />}
          isEmpty={(list) => list.length === 0}
          empty={
            <EmptyState
              icon={<MonitorSmartphone aria-hidden="true" />}
              title="No devices yet"
              description="A device appears here the first time the student signs in on it."
              className="py-6"
            />
          }
        >
          {(list) => (
            <DataTable
              caption={`Devices of ${name}`}
              columns={COLUMNS}
              rows={list}
              rowKey={(d) => d.id}
              actions={(d) => (
                <ConfirmButton
                  size="sm"
                  variant="secondary"
                  title={`Remove ${d.label || "this device"}?`}
                  description={
                    d.is_current
                      ? "This is the device in use now. The student is asked to register a device again on their next visit."
                      : "The device is forgotten. If the student uses it again it counts as a new device."
                  }
                  confirmLabel="Remove device"
                  onConfirm={() => {
                    removeAll.reset();
                    return removeOne.mutateAsync(d.id).catch(() => undefined);
                  }}
                >
                  Remove
                </ConfirmButton>
              )}
            />
          )}
        </QueryState>
      </CardBody>
    </Card>
  );
}
