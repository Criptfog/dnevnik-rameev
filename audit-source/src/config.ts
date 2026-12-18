/**
 * Адрес платформы «Моя карточка — Цифровой колледж» (Google Apps Script). Меняется без правки кода:
 * VITE_CARD_URL в .env.local. Код карточки сюда не кладём: он хранится только на устройстве (rameev.card.v2).
 */
export const CARD_URL: string =
  ((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_CARD_URL ?? '') ||
  'https://script.google.com/macros/s/AKfycbxTTrnD8BiDWJWpAF-edMcfo9AwY9qI9iAGWgkM5RN6SnslZ_YTjjX8TcuEFR7UPng/exec';
