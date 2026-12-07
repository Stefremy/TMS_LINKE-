"use client"

import { SpeedInsights } from "@vercel/speed-insights/next"

/** Page speed only: searches in the address can hold names and phone numbers, so everything after "?" or "#" stays out. */
export function PageSpeed() {
  return <SpeedInsights beforeSend={event => ({ ...event, url: event.url.split(/[?#]/)[0] })} />
}
