// Due dates are calendar dates; timestamps are instants in the viewer's time zone.
const dueDateFormatter = new Intl.DateTimeFormat("en-AU", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const timestampFormatter = new Intl.DateTimeFormat("en-AU", {
  day: "numeric", month: "short", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short",
});

export function formatDueDate(value: string): string {
  return dueDateFormatter.format(new Date(`${value.slice(0, 10)}T00:00:00.000Z`));
}

export function formatTimestamp(value: string): string {
  return timestampFormatter.format(new Date(value));
}
