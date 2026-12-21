import { config } from "../config.js";

export function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

// Travel time is distance based: minutesPerKm per km, never below 5 minutes.
export function travelMinutes(km: number): number {
  return Math.max(5, Math.round(km * config.minutesPerKm));
}
