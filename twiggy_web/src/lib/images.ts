/**
 * Media resolution helpers:
 * - Prefer real compressed WebP photographs stored in PostgreSQL (`/api/media/...`).
 * - Fall back gracefully to local Stitch JPEGs in `/public/images/` if missing or failed.
 */

const CUISINE_IMAGE_MAP: Record<string, string> = {
  'south indian': '/images/food_dosa_junction.jpg',
  'gujarati': '/images/food_north_thali.jpg',
  'biryani': '/images/food_biryani_house.jpg',
  'north indian': '/images/food_north_thali.jpg',
  'chinese': '/images/food_asian_wok.jpg',
  'healthy': '/images/food_healthy_bowl.jpg',
  'desserts': '/images/food_filter_coffee_dessert.jpg',
  'street food': '/images/food_dosa_junction.jpg',
  'seafood': '/images/food_biryani_house.jpg',
}

export const AUTH_HERO_IMAGE = '/images/auth_culinary_hero.jpg'

export function getCuisineImage(cuisine?: string | null): string {
  if (!cuisine) return '/images/food_north_thali.jpg'
  const key = cuisine.trim().toLowerCase()
  return CUISINE_IMAGE_MAP[key] ?? '/images/food_north_thali.jpg'
}

export function resolveRestaurantImage(
  imageUrl?: string | null,
  cuisine?: string | null,
): string {
  if (imageUrl && imageUrl.trim()) {
    return imageUrl.trim()
  }
  return getCuisineImage(cuisine)
}

export function resolveDishImage(
  imageUrl?: string | null,
  cuisine?: string | null,
): string {
  if (imageUrl && imageUrl.trim()) {
    return imageUrl.trim()
  }
  return getCuisineImage(cuisine)
}

export const ALL_LOCAL_IMAGES = [
  '/images/auth_culinary_hero.jpg',
  '/images/food_dosa_junction.jpg',
  '/images/food_biryani_house.jpg',
  '/images/food_north_thali.jpg',
  '/images/food_asian_wok.jpg',
  '/images/food_healthy_bowl.jpg',
  '/images/food_filter_coffee_dessert.jpg',
] as const
