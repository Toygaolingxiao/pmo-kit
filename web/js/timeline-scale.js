import { dayNumber, isoDate } from "./utils.js";

export function timelineGroups(startDay, totalDays, scale) {
  const groups = [];
  for (let offset = 0; offset < totalDays; offset += 1) {
    const date = new Date(`${isoDate(startDay + offset)}T00:00:00Z`);
    const weekday = date.getUTCDay();
    const key = scale === "day"
      ? isoDate(startDay + offset)
      : scale === "week"
        ? String(startDay + offset - (weekday + 6) % 7)
        : `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, start: startDay + offset, days: 0 };
      groups.push(group);
    }
    group.days += 1;
  }
  return groups;
}

export function timelineGroupLabel(group, scale) {
  const first = new Date(`${isoDate(group.start)}T00:00:00Z`);
  if (scale === "month") return `${first.getUTCFullYear()}年${first.getUTCMonth() + 1}月`;
  if (scale === "week") {
    const last = new Date(`${isoDate(group.start + group.days - 1)}T00:00:00Z`);
    return `${first.getUTCMonth() + 1}/${first.getUTCDate()} - ${last.getUTCMonth() + 1}/${last.getUTCDate()}`;
  }
  return `${first.getUTCDate()}<small>${["日", "月", "火", "水", "木", "金", "土"][first.getUTCDay()]}</small>`;
}
