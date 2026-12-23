"use client";

import { api, unwrap } from "@/lib/api/client";

import type { Schemas } from "../queries";

export type TrainerProfile = Schemas["TrainerProfile"];
export type Window = Schemas["Window"];
export type AvailabilityException = Schemas["AvailabilityException"];
export type TrainerBooking = Schemas["TrainerBooking"];
export type AdminBooking = Schemas["AdminBooking"];
export type TrainerState = Schemas["TrainerState"];

/**
 * Whose counselling hours a screen edits: the caller's own (`/staff/...`), or
 * one named trainer's, which only an admin may do (`/admin/.../trainers/{id}`).
 * The same components serve both; this is the only place that differs.
 */
export type Scope = { kind: "self" } | { kind: "trainer"; userId: string };

export const SELF: Scope = { kind: "self" };

export const counsellingKeys = {
  all: ["staff-counselling"] as const,
  sessions: ["staff-counselling", "sessions"] as const,
  bookings: ["staff-counselling", "all-bookings"] as const,
  trainers: ["staff-counselling", "trainers"] as const,
  scope: (scope: Scope) =>
    ["staff-counselling", scope.kind === "self" ? "self" : scope.userId] as const,
  profile: (scope: Scope) => [...counsellingKeys.scope(scope), "profile"] as const,
  windows: (scope: Scope) => [...counsellingKeys.scope(scope), "windows"] as const,
  exceptions: (scope: Scope) => [...counsellingKeys.scope(scope), "exceptions"] as const,
};

/** The profile, weekly hours and exceptions calls for one scope. */
export function hoursApi(scope: Scope) {
  if (scope.kind === "self") {
    return {
      profile: () => unwrap(api.GET("/api/v1/staff/counselling/profile")),
      saveProfile: (body: Schemas["UpdateTrainerProfile"]) =>
        unwrap(api.PUT("/api/v1/staff/counselling/profile", { body })),
      windows: () => unwrap(api.GET("/api/v1/staff/counselling/availability")),
      addWindow: (body: Schemas["WindowIn"]) =>
        unwrap(api.POST("/api/v1/staff/counselling/availability", { body })),
      updateWindow: (id: string, body: Schemas["WindowIn"]) =>
        unwrap(
          api.PUT("/api/v1/staff/counselling/availability/{window_id}", {
            params: { path: { window_id: id } },
            body,
          }),
        ),
      deleteWindow: (id: string) =>
        unwrap(
          api.DELETE("/api/v1/staff/counselling/availability/{window_id}", {
            params: { path: { window_id: id } },
          }),
        ),
      exceptions: () => unwrap(api.GET("/api/v1/staff/counselling/exceptions")),
      addException: (body: Schemas["ExceptionIn"]) =>
        unwrap(api.POST("/api/v1/staff/counselling/exceptions", { body })),
      updateException: (id: string, body: Schemas["ExceptionIn"]) =>
        unwrap(
          api.PUT("/api/v1/staff/counselling/exceptions/{exception_id}", {
            params: { path: { exception_id: id } },
            body,
          }),
        ),
      deleteException: (id: string) =>
        unwrap(
          api.DELETE("/api/v1/staff/counselling/exceptions/{exception_id}", {
            params: { path: { exception_id: id } },
          }),
        ),
    };
  }
  const user_id = scope.userId;
  return {
    profile: () =>
      unwrap(
        api.GET("/api/v1/admin/counselling/trainers/{user_id}/profile", {
          params: { path: { user_id } },
        }),
      ),
    saveProfile: (body: Schemas["UpdateTrainerProfile"]) =>
      unwrap(
        api.PUT("/api/v1/admin/counselling/trainers/{user_id}/profile", {
          params: { path: { user_id } },
          body,
        }),
      ),
    windows: () =>
      unwrap(
        api.GET("/api/v1/admin/counselling/trainers/{user_id}/availability", {
          params: { path: { user_id } },
        }),
      ),
    addWindow: (body: Schemas["WindowIn"]) =>
      unwrap(
        api.POST("/api/v1/admin/counselling/trainers/{user_id}/availability", {
          params: { path: { user_id } },
          body,
        }),
      ),
    updateWindow: (id: string, body: Schemas["WindowIn"]) =>
      unwrap(
        api.PUT("/api/v1/admin/counselling/trainers/{user_id}/availability/{window_id}", {
          params: { path: { user_id, window_id: id } },
          body,
        }),
      ),
    deleteWindow: (id: string) =>
      unwrap(
        api.DELETE("/api/v1/admin/counselling/trainers/{user_id}/availability/{window_id}", {
          params: { path: { user_id, window_id: id } },
        }),
      ),
    exceptions: () =>
      unwrap(
        api.GET("/api/v1/admin/counselling/trainers/{user_id}/exceptions", {
          params: { path: { user_id } },
        }),
      ),
    addException: (body: Schemas["ExceptionIn"]) =>
      unwrap(
        api.POST("/api/v1/admin/counselling/trainers/{user_id}/exceptions", {
          params: { path: { user_id } },
          body,
        }),
      ),
    updateException: (id: string, body: Schemas["ExceptionIn"]) =>
      unwrap(
        api.PUT("/api/v1/admin/counselling/trainers/{user_id}/exceptions/{exception_id}", {
          params: { path: { user_id, exception_id: id } },
          body,
        }),
      ),
    deleteException: (id: string) =>
      unwrap(
        api.DELETE("/api/v1/admin/counselling/trainers/{user_id}/exceptions/{exception_id}", {
          params: { path: { user_id, exception_id: id } },
        }),
      ),
  };
}
