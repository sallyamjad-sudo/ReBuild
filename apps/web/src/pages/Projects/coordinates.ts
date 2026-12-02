export type Coordinates = { latitude: number; longitude: number }

export function parseCoordinates(
  latitude: string,
  longitude: string,
): Coordinates | undefined {
  const decimal = /^-?\d{1,3}(\.\d{1,6})?$/
  if (!decimal.test(latitude) || !decimal.test(longitude)) return
  const point = { latitude: Number(latitude), longitude: Number(longitude) }
  if (Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180)
    return point
}

export function straightLineDistanceKm(a: Coordinates, b: Coordinates): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180
  const latDelta = radians(b.latitude - a.latitude)
  const lonDelta = radians(b.longitude - a.longitude)
  const chord =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(a.latitude)) *
      Math.cos(radians(b.latitude)) *
      Math.sin(lonDelta / 2) ** 2
  return 6371.0088 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, chord))))
}

export function locate() {
  return new Promise<Coordinates>((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('GPS is unavailable in this browser.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      () =>
        reject(
          new Error(
            'Your location was unavailable or permission was declined.',
          ),
        ),
      { timeout: 10000, maximumAge: 0 },
    )
  })
}
