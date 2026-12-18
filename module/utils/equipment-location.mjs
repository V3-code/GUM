// Modern equipment records have one location. Old flags are a fallback only.
export function equipmentLocation(system) {
  const location = String(system?.location ?? "").trim().toLowerCase();
  if (["equipped", "carried", "stored"].includes(location)) return location;
  return system?.stored === true ? "stored" : system?.equipped === true ? "equipped" : "carried";
}
