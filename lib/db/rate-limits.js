// ================================================================
//  lib/db/rate-limits.js — Rate limiting ذرّي عبر RPC في Supabase
//  ⚠️ لا يعتمد على الذاكرة (serverless-safe — يحل ISSUE-50)
//  ⚠️ لا يثق بأي مدخل من العميل — الـ key يُبنى من headers/IP
// ================================================================

import { supabaseAdmin } from '../supabase.js';

// ============================================================
//  ⚙️ التكوينات المعتمدة (centralized)
// ============================================================
export const RATE_LIMITS = {
  TOKEN_BY_IP_HOUR:    { scope: 'token_by_ip_hour',    max: 20, windowSec: 3600 },
  TOKEN_BY_IP_MINUTE:  { scope: 'token_by_ip_minute',  max: 5,  windowSec: 60   },
  TOKEN_BY_CHILD_HOUR: { scope: 'token_by_child_hour', max: 10, windowSec: 3600 },
  TOKEN_BY_SECRET_HOUR:{ scope: 'token_by_secret_hour', max: 15, windowSec: 3600 },
  SCAN_FAIL_BY_IP:     { scope: 'scan_fail_by_ip',     max: 10, windowSec: 3600 },
  PAYMENT_INIT_BY_IP_MINUTE:  { scope: 'payment_init_by_ip_minute',  max: 5,  windowSec: 60   },
  PAYMENT_INIT_BY_IP_HOUR:    { scope: 'payment_init_by_ip_hour',    max: 20, windowSec: 3600 },
  PAYMENT_INIT_BY_CHILD_HOUR: { scope: 'payment_init_by_child_hour', max: 10, windowSec: 3600 },
  PAYMENT_STATUS_BY_IP:{ scope: 'payment_status_by_ip', max: 90, windowSec: 60 }
};

// ============================================================
//  🌐 getClientIP — استخراج IP من headers Vercel (لا من body)
// ============================================================
export function getClientIP(req) {
  if (!req || !req.headers) return 'UNKNOWN';
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  return req.headers['x-real-ip'] || 'UNKNOWN';
}

// ============================================================
//  ✅ checkRateLimit — الفحص والزيادة (ذرّي)
//  - fail-open: إذا فشل الـ RPC، نسمح بالطلب (لأن الخدمة كلها معطلة أصلاً)
//  - يسجّل كل فشل بوضوح في الـ logs للتنبيه
// ============================================================
export async function checkRateLimit({ config, key }) {
  if (!config || !config.scope || !key) {
    console.warn('[rate-limit] missing params — fail-open');
    return { allowed: true, count: 0, resetAt: null, error: 'missing_params' };
  }

  // ✅ لا نطبّق على IPs غير معروفة (بيئة تطوير مثلاً)
  if (key === 'UNKNOWN') {
    return { allowed: true, count: 0, resetAt: null, error: 'unknown_ip' };
  }

  try {
    const { data, error } = await supabaseAdmin.rpc('check_and_increment_rate_limit', {
      p_scope: config.scope,
      p_key: String(key),
      p_max: config.max,
      p_window_seconds: config.windowSec
    });

    if (error) {
      console.error(`❌ [rate-limit] RPC error for ${config.scope}:`, error.message);
      return { allowed: true, count: 0, resetAt: null, error: 'rpc_error' };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      console.warn(`⚠️ [rate-limit] empty RPC result for ${config.scope}`);
      return { allowed: true, count: 0, resetAt: null, error: 'empty_result' };
    }

    return {
      allowed: row.allowed === true,
      count: row.current_count || 0,
      resetAt: row.reset_at || null,
      error: null
    };
  } catch (e) {
    console.error(`❌ [rate-limit] exception for ${config.scope}:`, e.message);
    return { allowed: true, count: 0, resetAt: null, error: 'exception' };
  }
}

// ============================================================
//  ✅ checkMultipleRateLimits — فحص عدة حدود دفعة واحدة
//  يعيد allowed=false إذا تجاوز أي حد
// ============================================================
export async function checkMultipleRateLimits(checks) {
  // تشغيل متوازٍ
  const results = await Promise.all(
    checks.map(c => checkRateLimit({ config: c.config, key: c.key }))
  );

  const exceeded = results.filter(r => r.allowed === false);
  if (exceeded.length > 0) {
    // اختر الحد الأكثر تقييداً للحصول على resetAt الأنسب
    const worst = exceeded.reduce((a, b) =>
      (a.resetAt && b.resetAt && new Date(a.resetAt) > new Date(b.resetAt)) ? a : b
    );
    return {
      allowed: false,
      results,
      resetAt: worst.resetAt || null
    };
  }

  return { allowed: true, results };
}