import { COMMERCE_API_URL } from './api';

export function formatINR(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (Number.isNaN(num)) return '₹0';
  const hasDecimals = Math.abs(num % 1) > 0.001;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatOrderCode(orderId: number): string {
  return `NM-${String(orderId).padStart(4, '0')}`;
}

export function resolveImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/api/images/')) {
    return `${COMMERCE_API_URL}${url}`;
  }
  return url;
}
