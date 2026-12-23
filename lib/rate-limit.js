// ================================================================
//  lib/rate-limit.js — Rate Limiting (Fixed Window via Supabase)
//  - يستخدم جدول RateLimits الموجود
//  - الحدود لكل endpoint (مصدر الحقيقة الوحيد)
//  - يحمي: H-19 (Token Enumeration) + C-6 (public endpoints)
// ================================================================

import { supabaseAdmin } from './supabase.js';
import { TABLES } from './db/tables.js';

// ============================================================
//  📋 الحدود لكل scope
//  - max: عدد الطلبات المسموح في النافذة
//  - windowSec: طول النافذة (ثواني)
//  - ملاحظة: عدّل الأرقام براحتك
// ============================================================
export const SCOPE_CONFIG = {
  // 🔒 H-19: Token endpoint
  token_by_ip_hour:    { max: 10, windowSec: 3600 },
  token_by_ip_minute:  { max: 3,  windowSec: 60   },
  token_by_child_hour: { max: 10, windowSec: 3600 },

  // 🔒 C-6: Public endpoints
  register_by_ip_hour:               { max: 5,  windowSec: 3600 },
  contact_by_ip_hour:                { max: 3,  windowSec: 3600 },
  subscribeNewsletter_by_ip_hour:    { max: 5,  windowSec: 3600 },
  demoRegister_by_ip_hour:           { max: 3,  windowSec: 3600 },
  reportError_by_ip_hour:            { max: 10, windowSec: 3600 },
  marketerLogin_by_ip_hour:          { max: 10, windowSec: 3600 },
  marketerRegister_by_ip_hour:       { max: 3,  windowSec: 3600 },
  marketerForgotPassword_by_ip_hour: { max: 5,  windowSec: 3600 },
  familyForgotPassword_by_ip_hour:   { max: 5,  windowSec: 3600 },
  createPaymobIntention_by_ip_hour:  { max: 5,  windowSec: 3600 },
  telegram_start_by_chat_hour:       { max: 10, windowSec: 3600 },

  // 🔒 H-43: completeFamilyMigration per IP
  familyMigration_by_ip_hour:        { max: 5,  windowSec: 3600 },
};

// ============================================================
//  🌐 getClientIP — استخراج IP من الطلب
// ============================================================
export function getClientIP(req) {
  const xff = req.headers['x-forwarded-for'] || '';
  if (xff) return xff.split(',')[0].trim();
  return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'unknown';
}

// ============================================================
//  ✅ checkRateLimit — الدالة الرئيسية
//  ترجع: { allowed: true/false, remaining, resetAt, message? }
//  Fail-open: لو في مشكلة DB → نسمح (أفضل من إيقاف الخدمة)
// ============================================================
export async function checkRateLimit(scope, identifier) {
  const config = SCOPE_CONFIG[scope];
  if (!config) {
    console.warn(`⚠️ [rate-limit] Unknown scope: ${scope}`);
    return { allowed: true };
  }

  const cleanId = String(identifier || '').trim();
  if (!cleanId) {
    return { allowed: true };
  }

  const now = Date.now();
  const resetAtIso = new Date(now + config.windowSec * 1000).toISOString();

  try {
    // 1. اقرأ الحالة الحالية
    const { data: existing, error: readErr } = await supabaseAdmin
      .from(TABLES.RATE_LIMITS)
      .select('count, reset_at')
      .eq('scope', scope)
      .eq('key', cleanId)
      .maybeSingle();

    if (readErr) {
      console.error(`❌ [rate-limit] read ${scope}:${cleanId}`, readErr.message);
      return { allowed: true }; // fail-open
    }

    // 2. مفيش صف → INSERT جديد
    if (!existing) {
      const { error: insertErr } = await supabaseAdmin
        .from(TABLES.RATE_LIMITS)
        .insert({
          scope,
          key: cleanId,
          count: 1,
          reset_at: resetAtIso
        });

      if (insertErr) {
        // ممكن race condition (طلب تاني عمل insert)
        console.warn(`⚠️ [rate-limit] insert race ${scope}:${cleanId}:`, insertErr.message);
        return { allowed: true };
      }

      return {
        allowed: true,
        remaining: config.max - 1,
        resetAt: resetAtIso
      };
    }

    // 3. صف موجود — افحص النافذة الزمنية
    const existingResetMs = new Date(existing.reset_at).getTime();

    if (existingResetMs <= now) {
      // ✅ النافذة انتهت → صفّر
      const { error: updErr } = await supabaseAdmin
        .from(TABLES.RATE_LIMITS)
        .update({
          count: 1,
          reset_at: resetAtIso
        })
        .eq('scope', scope)
        .eq('key', cleanId);

      if (updErr) {
        console.error(`❌ [rate-limit] reset ${scope}:${cleanId}`, updErr.message);
      }

      return {
        allowed: true,
        remaining: config.max - 1,
        resetAt: resetAtIso
      };
    }

    // 4. النافذة شغالة — افحص العداد
    const currentCount = parseInt(existing.count || 0, 10);

    if (currentCount >= config.max) {
      const remainingMin = Math.max(1, Math.ceil((existingResetMs - now) / 60000));
      return {
        allowed: false,
        remaining: 0,
        resetAt: existing.reset_at,
        message: 'تم تجاوز الحد المسموح. حاول مرة أخرى بعد ' + remainingMin + ' دقيقة.'
      };
    }

    // 5. زوّد العداد
    const newCount = currentCount + 1;
    const { error: updErr } = await supabaseAdmin
      .from(TABLES.RATE_LIMITS)
      .update({ count: newCount })
      .eq('scope', scope)
      .eq('key', cleanId);

    if (updErr) {
      console.error(`❌ [rate-limit] inc ${scope}:${cleanId}`, updErr.message);
    }

    return {
      allowed: true,
      remaining: Math.max(0, config.max - newCount),
      resetAt: existing.reset_at
    };

  } catch (err) {
    console.error(`❌ [rate-limit] exception:`, err.message);
    return { allowed: true }; // fail-open
  }
}

// ============================================================
//  🧹 cleanupRateLimits — مسح الصفوف المنتهية (cron)
// ============================================================
export async function cleanupRateLimits() {
  try {
    const { error } = await supabaseAdmin
      .from(TABLES.RATE_LIMITS)
      .delete()
      .lt('reset_at', new Date().toISOString());

    if (error) {
      console.error(`❌ [cleanupRateLimits]`, error.message);
      return { success: false, error: error.message };
    }

    console.log(`🧹 [cleanupRateLimits] تم تنظيف الصفوف المنتهية`);
    return { success: true };
  } catch (e) {
    console.error(`❌ [cleanupRateLimits]`, e.message);
    return { success: false, error: e.message };
  }
}