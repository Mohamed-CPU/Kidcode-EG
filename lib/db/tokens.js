// ================================================================
//  lib/db/tokens.js — إدارة TempTokens (QR Scan Tokens)
//  ⚠️ بعد Migration: كل الأعمدة timestamptz (UTC)
//  ✅ نستخدم new Date() / toISOString() فقط — مفيش Cairo local
// ================================================================

import crypto from 'crypto';
import { supabaseAdmin } from '../supabase.js';
import { TABLES, COLS_CHILDREN } from './tables.js';

// ============================================================
//  🕐 دوال التواريخ — UTC فقط
// ============================================================
function nowUTC() {
  return new Date().toISOString();
}

function futureUTC(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

// ============================================================
//  🔍 parseEgyptDate — (backward compat) — تُفسّر أي ISO/null
//  ملاحظة: العمود timestamptz بيرجّع ISO 8601 مع Z أو offset
//  الدالة دي مجرد wrapper آمن لـ new Date() — بتشتغل مع أي input
// ============================================================
export function parseEgyptDate(value) {
  if (!value) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const d = new Date(String(value).trim());
  return isNaN(d.getTime()) ? null : d;
}

const TOKEN_DURATION_MIN = 5;

// ============================================================
//  🔑 generateToken — UUID 24 حرف
// ============================================================
function generateToken() {
  return crypto.randomUUID().replace(/-/g, '').substring(0, 24);
}

// ============================================================
//  🔍 getActiveTokenForChild — توكن نشط
// ============================================================
export async function getActiveTokenForChild(childID) {
  const cleanID = String(childID || '').trim();
  if (!cleanID) return null;

  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.TEMP_TOKENS)
      .select('token,childid,expiresat,used')
      .eq('childid', cleanID)
      .eq('used', 'لا')
      .order('expiresat', { ascending: false })
      .limit(5);

    if (error || !data || data.length === 0) return null;

    // ✅ expiresat هو ISO (من timestamptz) — نمرره على parseEgyptDate
    const nowMs = Date.now();
    for (const row of data) {
      const expDate = parseEgyptDate(row.expiresat);
      if (expDate && nowMs < expDate.getTime()) {
        return {
          token: row.token,
          childID: String(row.childid || '').trim(),
          expiresAt: row.expiresat
        };
      }
    }
    return null;

  } catch (e) {
    console.error('❌ [getActiveTokenForChild]', e.message);
    return null;
  }
}

// ============================================================
//  ✅ createOneTimeToken — إنشاء أو استرجاع توكن
// ============================================================
export async function createOneTimeToken(params) {
  const cleanID     = String(params.childID || '').trim();
  const cleanSecret = String(params.secret  || '').trim();

  if (!cleanID && !cleanSecret) {
    return {
      success: false,
      code: 'child_not_found',
      childID: '',
      message: 'معرف الطفل مفقود.'
    };
  }

  const t0 = Date.now();

  try {
    // 1. جيب الطفل — lookup by secret (new) or child_id (legacy)
    let child;
    let lookupBySecret = false;

    if (cleanSecret) {
      // 🆕 NEW FLOW — proof of possession (#06 fix)
      lookupBySecret = true;
      const hash = crypto.createHash('sha256').update(cleanSecret).digest('hex');
      const { data, error } = await supabaseAdmin
        .from(TABLES.CHILDREN)
        .select('*')
        .eq(COLS_CHILDREN.qr_secret_hash, hash)
        .maybeSingle();

      if (error || !data) {
        console.log(`❌ [createOneTimeToken] invalid qr secret`);
        return {
          success: false,
          code: 'invalid_qr',
          childID: '',
          message: 'رمز QR غير صالح.'
        };
      }
      child = data;
    } else {
      // ✅ LEGACY FLOW — lookup by child_id (11 GAS children + any old cards)
      const { data, error } = await supabaseAdmin
        .from(TABLES.CHILDREN)
        .select('*')
        .eq(COLS_CHILDREN.child_id, cleanID)
        .maybeSingle();

      if (error || !data) {
        console.log(`❌ [createOneTimeToken] ${cleanID} NOT FOUND`);
        return {
          success: false,
          code: 'child_not_found',
          childID: cleanID,
          message: 'لا يوجد طفل مسجل بهذا المعرف.'
        };
      }

      // 🔴🔴 LEGACY GUARD — يمنع تجاوز الحماية على الأطفال الجدد
      //      بدون هذا الحارس، أي مهاجم يستخدم ?id= بدل ?s= ويتجاوز #06
      if (data[COLS_CHILDREN.qr_secret_hash]) {
        console.warn(`🔒 [createOneTimeToken] legacy attempt on protected child: ${cleanID}`);
        return {
          success: false,
          code: 'proof_of_possession_required',
          childID: '',
          message: 'يرجى مسح رمز QR الأصلي من الكارت.'
        };
      }

      child = data;
    }

    const actualID   = String(child[COLS_CHILDREN.child_id]   || '').trim();
    const actualName = String(child[COLS_CHILDREN.child_name] || '').trim();
    const status     = String(child[COLS_CHILDREN.status]     || '').trim().toLowerCase();
    const expiryRaw  = child[COLS_CHILDREN.expiry_date];

    // 🆕 #21 mitigation: don't leak childID/childName in errors for new flow
    //    (legacy flow keeps exposing — backward compat for 11 GAS children)
    const leakID   = lookupBySecret ? '' : actualID;
    const leakName = lookupBySecret ? '' : actualName;

    // 2. فحص الحالات بالترتيب
    if (status === 'deleted') {
      return { success: false, code: 'account_deleted', childID: leakID, childName: leakName,
        message: 'هذا الحساب تم حذفه. للاستفسار تواصل مع الدعم: support@kidcode-eg.com' };
    }
    if (status === 'disabled') {
      return { success: false, code: 'account_disabled', childID: leakID, childName: leakName,
        message: 'هذا الحساب معطّل مؤقتاً من قبل ولي الأمر.' };
    }
    if (status === 'pending') {
      return { success: false, code: 'account_pending', childID: leakID, childName: leakName,
        message: 'الحساب قيد التفعيل، سيتم تفعيله خلال 24 ساعة.' };
    }
    if (status === 'suspended') {
      return { success: false, code: 'account_suspended', childID: leakID, childName: leakName,
        message: 'هذا الحساب موقوف مؤقتاً من قِبل الإدارة.' };
    }

    // 3. فحص expiry — timestamptz → parseEgyptDate (ISO آمن)
    if (expiryRaw) {
      const expiryDate = parseEgyptDate(expiryRaw);
      if (expiryDate && expiryDate.getTime() < Date.now()) {
        if (status === 'active') {
          await supabaseAdmin
            .from(TABLES.CHILDREN)
            .update({ [COLS_CHILDREN.status]: 'expired' })
            .eq(COLS_CHILDREN.child_id, actualID);
        }
        return { success: false, code: 'account_expired', childID: leakID, childName: leakName,
          message: 'انتهى اشتراك هذا الحساب.' };
      }
    }

    if (status !== 'active') {
      return { success: false, code: 'account_inactive', childID: leakID, childName: leakName,
        message: 'هذا الحساب غير نشط حالياً.' };
    }

    // 4. ابحث عن توكن نشط (باستخدام actualID)
    const active = await getActiveTokenForChild(actualID);

    let token;
    if (active) {
      token = active.token;
      console.log(`🔄 [createOneTimeToken] ${actualID} — توكن نشط موجود`);
    } else {
      // 5. أنشئ توكن جديد — UTC ISO صريح
      token = generateToken();
      const createdAt = nowUTC();
      const expiresAt = futureUTC(TOKEN_DURATION_MIN);

      const { error: insertError } = await supabaseAdmin
        .from(TABLES.TEMP_TOKENS)
        .insert({
          token,
          childid: actualID,
          createdat: createdAt,
          expiresat: expiresAt,
          used: 'لا',
          counted: 'لا'
        });

      if (insertError) {
        console.error(`❌ [createOneTimeToken] insert error:`, insertError.message);
        return { success: false, code: 'server_error', childID: leakID, childName: leakName,
          message: 'خطأ في الخادم. تواصل مع الدعم.' };
      }

      console.log(`✅ [createOneTimeToken] ${actualID} — توكن جديد (${Date.now() - t0}ms)`);
    }

    // 6. نجاح — return actualID (مطلوب للـ redirect)
    return {
      success: true,
      token,
      childID: actualID,
      childName: actualName
    };

  } catch (err) {
    console.error(`❌ [createOneTimeToken] ${err.message}`);
    return {
      success: false,
      code: 'server_error',
      childID: '',
      message: 'حدث خطأ غير متوقع. تواصل مع الدعم.'
    };
  }
}

// ============================================================
//  ✅ validateOneTimeToken — التحقق من التوكن
//  ✅ بعد Migration: expiresat هو ISO (timestamptz) → new Date()
// ============================================================
export async function validateOneTimeToken(token) {
  if (!token) return null;

  try {
    const { data, error } = await supabaseAdmin
      .from(TABLES.TEMP_TOKENS)
      .select('*')
      .eq('token', token)
      .maybeSingle();

    if (error || !data) return null;

    const used = String(data.used || '').trim();
    const expiresRaw = data.expiresat;

    // ✅ فحص used
    if (used === 'نعم') {
      console.log(`⛔ [validateOneTimeToken] التوكن معطّل (USED='نعم')`);
      return null;
    }

    // ✅ فحص expiry
    let expiresDate = null;
    if (expiresRaw) {
      expiresDate = parseEgyptDate(expiresRaw);
      if (expiresDate && Date.now() > expiresDate.getTime()) {
        console.log(`⏰ [validateOneTimeToken] التوكن منتهي`);
        return null;
      }
    }

    return {
      childID: String(data.childid || '').trim(),
      valid: true,
      // ✅ ISO 8601 UTC صريح (مع Z) — جاهز لـ parseToDate في المتصفح
      expiry: expiresDate ? expiresDate.toISOString() : null
    };

  } catch (e) {
    console.error('❌ [validateOneTimeToken]', e.message);
    return null;
  }
}

// ============================================================
//  ✅ markTokenAsUsed — تعليم التوكن كمستخدم
// ============================================================
export async function markTokenAsUsed(token) {
  try {
    if (!token) return { success: false, error: 'token_missing' };

    const { error } = await supabaseAdmin
      .from(TABLES.TEMP_TOKENS)
      .update({ used: 'نعم' })
      .eq('token', token);

    if (error) {
      console.error(`❌ [markTokenAsUsed]`, error.message);
      return { success: false, error: error.message };
    }

    console.log(`✅ [markTokenAsUsed] ${String(token).substring(0, 8)}...`);
    return { success: true };

  } catch (e) {
    console.error('❌ [markTokenAsUsed]', e.message);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  ✅ markTokenAsCounted — تعليم التوكن كمحسوب (ذرّي)
//  - يحدّث counted = 'نعم' فقط إذا لم تكن 'نعم' بالفعل
//  - يعيد wasCounted = true إذا نجح التحديث (أي أن هذا أول طلب)
//  - يعيد wasCounted = false إذا كان محسوبًا مسبقًا (طلب مكرر)
// ============================================================
export async function markTokenAsCounted(token) {
  try {
    if (!token) return { success: false, wasCounted: false, error: 'token_missing' };

    const { data, error } = await supabaseAdmin
      .from(TABLES.TEMP_TOKENS)
      .update({ counted: 'نعم' })
      .eq('token', token)
      .neq('counted', 'نعم')
      .select('token');

    if (error) {
      return { success: false, wasCounted: false, error: error.message };
    }

    // إذا أرجع Supabase صفًا، فالتحديث نجح → هذا أول طلب
    // إذا أرجع مصفوفة فارغة، فالقيمة كانت 'نعم' بالفعل → طلب مكرر
    const wasCounted = Array.isArray(data) && data.length > 0;

    return { success: true, wasCounted };

  } catch (e) {
    return { success: false, wasCounted: false, error: e.message };
  }
}