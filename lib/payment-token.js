// ================================================================
//  lib/payment-token.js — AES-256-GCM payment token (#07 privacy)
//  - يخفي childID + plan من URL
//  - stateless (لا DB lookup) — AES-GCM مع auth tag
//  - multi-use within expiry
//  - يحتاج env var: PAYMENT_TOKEN_SECRET (64 hex chars = 32 bytes)
// ================================================================

import crypto from 'crypto';

const KEY_HEX = String(process.env.PAYMENT_TOKEN_SECRET || '').trim();
const HEX_RE = /^[0-9a-fA-F]{64}$/;
const KEY_LEN_OK = HEX_RE.test(KEY_HEX);
const KEY_BUFFER = KEY_LEN_OK ? Buffer.from(KEY_HEX, 'hex') : null;
const KEY = (KEY_BUFFER && KEY_BUFFER.length === 32) ? KEY_BUFFER : null;

if (!KEY) {
  console.warn('⚠️ [payment-token] PAYMENT_TOKEN_SECRET missing or invalid (need exactly 64 hex chars 0-9a-f). Payment tokens will be disabled — falling back to legacy URL.');
}

const IV_LEN = 12;    // GCM standard
const TAG_LEN = 16;   // GCM standard
const DEFAULT_EXPIRY_DAYS = 7;

// ============================================================
//  🔐 generatePaymentToken — ينشئ token مشفر
//  يرجع null لو المفتاح مش متضبط
// ============================================================
export function generatePaymentToken({ childID, plan, expiryDays }) {
  if (!KEY) return null;
  if (!childID || !plan) return null;

  try {
    const days = Number.isFinite(expiryDays) && expiryDays > 0
      ? expiryDays
      : DEFAULT_EXPIRY_DAYS;

    const expiryUnix = Math.floor(Date.now() / 1000) + (days * 24 * 60 * 60);

    const payload = JSON.stringify({
      c: String(childID).trim().toUpperCase(),
      p: String(plan).trim(),
      e: expiryUnix
    });

    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();

    const combined = Buffer.concat([iv, tag, encrypted]);
    return combined.toString('base64url');

  } catch (e) {
    console.error('❌ [generatePaymentToken]', e.message);
    return null;
  }
}

// ============================================================
//  🔓 verifyPaymentToken — يفك التشفير ويتحقق
//  يرجع:
//    { valid: true, childID, plan, expiryUnix }
//    { valid: false, reason: 'missing_secret'|'invalid'|'expired' }
// ============================================================
export function verifyPaymentToken(token) {
  if (!KEY) return { valid: false, reason: 'missing_secret' };

  const clean = String(token || '').trim();
  if (!clean) return { valid: false, reason: 'invalid' };

  try {
    const combined = Buffer.from(clean, 'base64url');
    if (combined.length < IV_LEN + TAG_LEN + 1) {
      return { valid: false, reason: 'invalid' };
    }

    const iv = combined.subarray(0, IV_LEN);
    const tag = combined.subarray(IV_LEN, IV_LEN + TAG_LEN);
    const encrypted = combined.subarray(IV_LEN + TAG_LEN);

    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const payload = JSON.parse(decrypted.toString('utf8'));

    if (!payload || typeof payload !== 'object') {
      return { valid: false, reason: 'invalid' };
    }
    if (!payload.c || !payload.p || typeof payload.e !== 'number') {
      return { valid: false, reason: 'invalid' };
    }

    if (payload.e < Math.floor(Date.now() / 1000)) {
      return { valid: false, reason: 'expired' };
    }

    return {
      valid: true,
      childID: String(payload.c).trim(),
      plan: String(payload.p).trim(),
      expiryUnix: payload.e
    };

  } catch (e) {
    // GCM auth tag mismatch أو JSON parse فشل → invalid
    return { valid: false, reason: 'invalid' };
  }
}

// ============================================================
//  🆘 isPaymentTokenEnabled — helper للتشخيص
// ============================================================
export function isPaymentTokenEnabled() {
  return KEY_LEN_OK;
}