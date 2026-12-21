import { useEffect, useState } from 'react'
import { resolveDishImage, resolveRestaurantImage } from '../../lib/images'

interface FoodThumbProps {
  src?: string | null
  alt: string
  kind?: 'dish' | 'restaurant'
  cuisine?: string | null
  className?: string
  loading?: 'lazy' | 'eager'
}

/**
 * Renders a crisp real WebP photograph served from PostgreSQL (`/api/media/...`)
 * with automatic fallback to local Stitch JPEGs on missing URL or load error.
 */
export function FoodThumb({
  src,
  alt,
  kind = 'dish',
  cuisine,
  className = '',
  loading = 'lazy',
}: FoodThumbProps) {
  const resolved =
    kind === 'restaurant'
      ? resolveRestaurantImage(src, cuisine)
      : resolveDishImage(src, cuisine)
  const fallback =
    kind === 'restaurant'
      ? resolveRestaurantImage(null, cuisine)
      : resolveDishImage(null, cuisine)

  const [currentSrc, setCurrentSrc] = useState(resolved)

  useEffect(() => {
    setCurrentSrc(resolved)
  }, [resolved])

  return (
    <img
      src={currentSrc}
      alt={alt}
      loading={loading}
      onError={() => {
        if (currentSrc !== fallback) {
          setCurrentSrc(fallback)
        }
      }}
      className={className}
    />
  )
}
