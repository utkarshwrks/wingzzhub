import { afterEach, describe, expect, it } from "vitest";

import {
  addDays,
  bookingDays,
  calendarDayParts,
  formatCalendarDay,
  formatClockTime,
  formatIndiaTime,
  formatIndiaTimeRange,
  formatMinutes,
  formatSessionTime,
  formatSessionTimeWithYear,
  groupByIndiaDate,
  groupByPartOfDay,
  indiaDate,
  indiaToday,
  isCalendarDate,
  minutesOfDay,
  partOfDay,
  slotRanges,
  uniqueByStart,
} from "@/features/counselling/lib/time";

const slot = (starts_at: string, trainer_id = "t1") => ({ starts_at, trainer_id });

describe("India time", () => {
  it("shows 04:30Z as 10:00 am IST", () => {
    expect(formatSessionTime("2026-12-28T04:30:00Z")).toBe("Mon 28 Dec, 10:00 am IST");
    expect(formatIndiaTime("2026-12-28T04:30:00Z")).toBe("10:00 am");
    expect(formatSessionTimeWithYear("2026-12-28T04:30:00Z")).toBe("Mon 28 Dec 2026, 10:00 am IST");
  });

  it("accepts an instant written with another offset", () => {
    expect(formatSessionTime("2026-12-28T10:00:00+05:30")).toBe("Mon 28 Dec, 10:00 am IST");
    expect(formatSessionTime("2026-12-27T23:30:00-05:00")).toBe("Mon 28 Dec, 10:00 am IST");
  });

  it("writes noon, midnight and the afternoon the usual way", () => {
    expect(formatIndiaTime("2026-12-28T06:30:00Z")).toBe("12:00 pm");
    expect(formatIndiaTime("2026-12-27T18:30:00Z")).toBe("12:00 am");
    expect(formatIndiaTime("2026-12-28T12:15:00Z")).toBe("5:45 pm");
    expect(formatIndiaTimeRange("2026-12-28T04:30:00Z", "2026-12-28T05:00:00Z")).toBe(
      "10:00 am to 10:30 am",
    );
  });

  it("puts an instant on its India day at the day's edges", () => {
    // 18:29:59Z is 11:59:59 pm in India; one second later it is the next day.
    expect(indiaDate("2026-12-27T18:29:59Z")).toBe("2026-12-27");
    expect(indiaDate("2026-12-27T18:30:00Z")).toBe("2026-12-28");
    expect(formatSessionTime("2026-12-27T18:30:00Z")).toBe("Mon 28 Dec, 12:00 am IST");
    expect(formatSessionTime("2026-12-31T18:30:00Z")).toBe("Fri 1 Jan, 12:00 am IST");
    expect(indiaToday(new Date("2026-12-23T20:00:00Z"))).toBe("2026-12-24");
    expect(indiaToday(Date.parse("2026-12-23T10:00:00Z"))).toBe("2026-12-23");
  });

  it("shows a dash for a missing or broken time", () => {
    expect(formatSessionTime(null)).toBe("—");
    expect(formatSessionTime("not a date")).toBe("—");
    expect(formatIndiaTime(undefined)).toBe("—");
    expect(indiaDate("nope")).toBe("");
  });
});

describe("a device in another time zone", () => {
  const original = process.env.TZ;
  afterEach(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });

  it.each(["America/Los_Angeles", "Pacific/Kiritimati", "Europe/London", "Asia/Kolkata", "UTC"])(
    "shows the same India time when the device is in %s",
    (zone) => {
      process.env.TZ = zone;
      // Proof that the device zone really changed for this test.
      const deviceOffset = new Date("2026-12-28T04:30:00Z").getTimezoneOffset();
      const expected: Record<string, number> = {
        "America/Los_Angeles": 480,
        "Pacific/Kiritimati": -840,
        "Europe/London": 0,
        "Asia/Kolkata": -330,
        UTC: 0,
      };
      expect(deviceOffset).toBe(expected[zone]);

      expect(formatSessionTime("2026-12-28T04:30:00Z")).toBe("Mon 28 Dec, 10:00 am IST");
      expect(indiaDate("2026-12-27T18:30:00Z")).toBe("2026-12-28");
      expect(indiaDate("2026-12-27T18:29:59Z")).toBe("2026-12-27");
      expect(indiaToday(new Date("2026-12-23T20:00:00Z"))).toBe("2026-12-24");
      expect(partOfDay("2026-12-28T04:30:00Z")).toBe("morning");
      expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
      expect(formatCalendarDay("2026-12-28")).toBe("Mon 28 Dec");
      expect([...groupByIndiaDate([slot("2026-12-27T18:30:00Z")]).keys()]).toEqual(["2026-12-28"]);
    },
  );
});

describe("calendar dates", () => {
  it("moves by whole days across months, years and leap days", () => {
    expect(addDays("2026-12-23", 0)).toBe("2026-12-23");
    expect(addDays("2026-12-23", 14)).toBe("2027-01-06");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(addDays("junk", 3)).toBe("junk");
  });

  it("knows a real date from a made-up one", () => {
    expect(isCalendarDate("2026-12-23")).toBe(true);
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(isCalendarDate("2026-1-5")).toBe(false);
    expect(isCalendarDate("")).toBe(false);
  });

  it("lists today and the days up to the horizon", () => {
    expect(bookingDays("2026-12-30", 3)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
    expect(bookingDays("2026-12-30", 0)).toEqual(["2026-12-30"]);
    expect(bookingDays("2026-12-30", -4)).toEqual(["2026-12-30"]);
  });

  it("asks for slots in ranges the API accepts", () => {
    expect(slotRanges("2026-12-23", 14)).toEqual([{ from: "2026-12-23", to: "2027-01-06" }]);
    expect(slotRanges("2026-12-23", 29)).toEqual([{ from: "2026-12-23", to: "2027-01-21" }]);
    expect(slotRanges("2026-12-23", 45)).toEqual([
      { from: "2026-12-23", to: "2027-01-21" },
      { from: "2027-01-22", to: "2027-02-06" },
    ]);
  });

  it("names a calendar date without shifting it", () => {
    expect(calendarDayParts("2026-12-28")).toEqual({ weekday: "Mon", day: "28", month: "Dec" });
    expect(formatCalendarDay("2027-01-01")).toBe("Fri 1 Jan");
    expect(formatCalendarDay("junk")).toBe("—");
  });
});

describe("slots", () => {
  it("sorts each India day's slots and keeps days in order", () => {
    const days = groupByIndiaDate([
      slot("2026-12-28T08:30:00Z"),
      slot("2026-12-29T18:45:00Z"),
      slot("2026-12-28T04:30:00Z"),
    ]);
    expect([...days.keys()]).toEqual(["2026-12-28", "2026-12-30"]);
    expect(days.get("2026-12-28")!.map((s) => s.starts_at)).toEqual([
      "2026-12-28T04:30:00Z",
      "2026-12-28T08:30:00Z",
    ]);
  });

  it("groups a day into morning, afternoon and evening by India time", () => {
    expect(partOfDay("2026-12-28T06:29:00Z")).toBe("morning");
    expect(partOfDay("2026-12-28T06:30:00Z")).toBe("afternoon");
    expect(partOfDay("2026-12-28T11:29:00Z")).toBe("afternoon");
    expect(partOfDay("2026-12-28T11:30:00Z")).toBe("evening");
    expect(partOfDay("2026-12-27T18:30:00Z")).toBe("morning");
    const groups = groupByPartOfDay([slot("2026-12-28T04:30:00Z"), slot("2026-12-28T12:30:00Z")]);
    expect(groups.map((g) => g.part)).toEqual(["morning", "evening"]);
  });

  it("lists a time once when two trainers offer it", () => {
    const unique = uniqueByStart([
      slot("2026-12-28T04:30:00Z", "a"),
      slot("2026-12-28T10:00:00+05:30", "b"),
      slot("2026-12-28T05:00:00Z", "b"),
    ]);
    expect(unique.map((s) => s.trainer_id)).toEqual(["a", "b"]);
  });
});

describe("lengths and clock times", () => {
  it("writes minutes in words", () => {
    expect(formatMinutes(30)).toBe("30 minutes");
    expect(formatMinutes(1)).toBe("1 minute");
    expect(formatMinutes(60)).toBe("1 hour");
    expect(formatMinutes(90)).toBe("1 hour 30 minutes");
    expect(formatMinutes(120)).toBe("2 hours");
    expect(formatMinutes(1440)).toBe("24 hours");
    expect(formatMinutes(2880)).toBe("2 days");
  });

  it("reads and writes wall-clock times", () => {
    expect(minutesOfDay("10:00")).toBe(600);
    expect(minutesOfDay("24:00")).toBe(1440);
    expect(minutesOfDay("24:30")).toBeNull();
    expect(minutesOfDay("9:00")).toBeNull();
    expect(formatClockTime("10:00")).toBe("10:00 am");
    expect(formatClockTime("13:05")).toBe("1:05 pm");
    expect(formatClockTime("00:00")).toBe("12:00 am");
    expect(formatClockTime("12:00")).toBe("12:00 pm");
    expect(formatClockTime("24:00")).toBe("midnight");
    expect(formatClockTime(null)).toBe("—");
  });
});
