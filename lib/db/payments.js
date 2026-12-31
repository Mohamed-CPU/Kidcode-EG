// ================================================================
//  lib/db/payments.js — إدارة عمليات الدفع (Paymob)
// ================================================================

import crypto from 'crypto';
import { supabaseAdmin } from '../supabase.js';
import { TABLES, COLS_CHILDREN } from './tables.js';

// ============================================================
//  🕐 توقيت UTC
// ============================================================
function nowUTC() {
  return new Date().toISOString();
}

// ============================================================
//  💰 amounts/plans
// ============================================================
const PLAN_PRICES = {
  '6 أشهر': 250,
  'عام واحد': 500
};

const PLAN_DAYS = {
  '6 أشهر': 180,
  'عام واحد': 365
};

// ============================================================
//  1️⃣ createPayment — إنشاء سجل دفع جديد (pending)
// ============================================================
export async function createPayment({ childID, amountCents, plan, type, intentionId, integrationId, paymobOrderId, metadata, attemptNumber, paymentMethod }) {
  try {
    const id = crypto.randomUUID();

    const row = {
      id,
      child_id: childID,
      paymob_intention_id: intentionId || null,
      paymob_order_id: paymobOrderId || null,
      amount_cents: amountCents,
      currency: 'EGP',
      status: 'pending',
      type: type || 'initial',
      plan: plan || null,
      integration_id: integrationId || null,
      metadata: metadata || null,
      attempt_number: attemptNumber || 1,
      payment_method: paymentMethod || 'unknown'
    };

    const { error } = await supabaseAdmin.from(TABLES.PAYMENTS).insert(row);
    if (error) return { success: false, error: error.message };

    return { success: true, id };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ============================================================
//  2️⃣ getLastPayment — آخر عملية دفع لطفل
// ============================================================
export async function getLastPayment(childID) {
  try {
    const { data } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('*')
      .eq('child_id', childID)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return data || null;
  } catch (e) {
    return null;
  }
}

// ============================================================
//  3️⃣ getPendingPayment — عملية دفع معلقة (آخر N دقايق)
// ============================================================
export async function getPendingPayment(childID, maxAgeMinutes) {
  const minutes = maxAgeMinutes || 2;  // ✅ 2 دقائق بدل 10
  const cutoff = new Date(Date.now() - minutes * 60 * 1000).toISOString();

  try {
    const { data } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('*')
      .eq('child_id', childID)
      .eq('status', 'pending')
      .gte('created_at', cutoff)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (data) {
      // ✅ Math.max(0, ...) يحمي من negative age (TZ bug أو clock skew)
      const createdUTC = new Date(data.created_at).getTime();
      const ageSeconds = Math.max(0, Math.floor((Date.now() - createdUTC) / 1000));
      const ageMinutes = ageSeconds / 60;

      if (ageMinutes > 2) {
        await supabaseAdmin
          .from(TABLES.PAYMENTS)
          .update({ status: 'failed' })
          .eq('id', data.id);
        return null;
      }
    }

    return data || null;
  } catch (e) {
    return null;
  }
}

// ============================================================
//  4️⃣ countPaidPayments
// ============================================================
export async function countPaidPayments(childID) {
  try {
    const { count } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('id', { count: 'exact', head: true })
      .eq('child_id', childID)
      .eq('status', 'paid');
    return count || 0;
  } catch (e) {
    return 0;
  }
}

// ============================================================
//  5️⃣ getPaymentByOrderId
// ============================================================
export async function getPaymentByOrderId(orderId) {
  try {
    const { data } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('*')
      .eq('paymob_order_id', orderId)
      .maybeSingle();
    return data || null;
  } catch (e) {
    return null;
  }
}

// ============================================================
//  6️⃣ processPaymentWebhook — معالجة webhook من Paymob
// ============================================================
export async function processPaymentWebhook({ childId, paymobOrderId, success, metadata }) {
  try {
    // 1. Fast-path idempotency: لو الدفعة اتقفلت paid خلاص، منعملش حاجة تاني
    const existing = await getPaymentByOrderId(paymobOrderId);
    if (existing && existing.status === 'paid') {
      return { success: true, alreadyPaid: true, payment: existing };
    }

    // 2. البحث عن الدفعة المستهدفة
    let targetPayment = existing;

    if (!targetPayment) {
      const { data } = await supabaseAdmin
        .from(TABLES.PAYMENTS)
        .select('*')
        .eq('child_id', childId)
        .in('status', ['pending', 'failed'])
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      targetPayment = data;
    }

    if (!targetPayment) {
      console.warn(`[processPaymentWebhook] لا يوجد payment صالح للتحديث للطفل ${childId} | order: ${paymobOrderId}`);
      return { success: false, error: 'no_payment_found' };
    }

    // ✅ #12: التحقق من المبلغ والعملة (فقط للـ webhooks الناجحة)
    if (success) {
      const receivedAmountCents = metadata && metadata.amount_cents != null
        ? parseInt(metadata.amount_cents, 10)
        : NaN;

      if (!Number.isFinite(receivedAmountCents) || receivedAmountCents <= 0) {
        console.error(
          `[processPaymentWebhook] MISSING/INVALID amount_cents | child=${childId} | order=${paymobOrderId}`
        );
        return { success: false, error: 'missing_amount' };
      }

      if (receivedAmountCents !== targetPayment.amount_cents) {
        console.error(
          `[processPaymentWebhook] 🚨 AMOUNT MISMATCH | child=${childId} | order=${paymobOrderId} | ` +
          `paid=${receivedAmountCents} | expected=${targetPayment.amount_cents}`
        );
        return { success: false, error: 'amount_mismatch' };
      }

      const receivedCurrency = metadata && metadata.currency
        ? String(metadata.currency).toUpperCase()
        : null;
      if (receivedCurrency && targetPayment.currency &&
          receivedCurrency !== String(targetPayment.currency).toUpperCase()) {
        console.error(
          `[processPaymentWebhook] 🚨 CURRENCY MISMATCH | child=${childId} | ` +
          `paid=${receivedCurrency} | expected=${targetPayment.currency}`
        );
        return { success: false, error: 'currency_mismatch' };
      }

      // integration_id check — warning فقط (المستخدم ممكن يغيّر وسيلة الدفع)
      if (metadata && metadata.integrationId) {
        const receivedIntId = parseInt(metadata.integrationId, 10);
        const expectedIntId = parseInt(targetPayment.integration_id, 10);
        if (!isNaN(receivedIntId) && !isNaN(expectedIntId) && receivedIntId !== expectedIntId) {
          console.warn(
            `[processPaymentWebhook] Integration ID mismatch (warning only) | ` +
            `paid=${receivedIntId} | expected=${expectedIntId}`
          );
        }
      }
    }

    // 3. تحديث الدفعة — ✅ #13: atomic transition
    const newStatus = success ? 'paid' : 'failed';

    let paymentMethod = 'unknown';
    const receivedIntegrationId = metadata && metadata.integrationId ? parseInt(metadata.integrationId, 10) : null;
    const cardId = parseInt(process.env.PAYMOB_INTEGRATION_ID, 10);
    const walletId = parseInt(process.env.PAYMOB_WALLET_INTEGRATION_ID, 10);
    const applePayId = parseInt(process.env.PAYMOB_APPLEPAY_INTEGRATION_ID, 10);

    if (receivedIntegrationId === cardId) paymentMethod = 'card';
    else if (receivedIntegrationId === walletId) paymentMethod = 'wallet';
    else if (receivedIntegrationId === applePayId) paymentMethod = 'apple_pay';

    const updates = {
      status: newStatus,
      paymob_order_id: paymobOrderId,
      metadata: metadata || null,
      payment_method: paymentMethod
    };

    if (success) {
      updates.paid_at = nowUTC();
      if (metadata && metadata.transactionId) {
        updates.paymob_transaction_id = String(metadata.transactionId);
      }
    }

    // ✅ #13: Atomic UPDATE — WHERE status IN ('pending', 'failed')
    // - Postgres يقفل الصف لأول UPDATE — التاني هياخد 0 rows
    // - لو 0 rows → race condition → نرجّع alreadyPaid (ما فيش تفعيل مزدوج)
    const { data: updated, error } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .update(updates)
      .eq('id', targetPayment.id)
      .in('status', ['pending', 'failed'])
      .select('id,status');

    if (error) return { success: false, error: error.message };

    if (!updated || updated.length === 0) {
      // حد تاني عدّل الصف — نشوف الحالة الحالية
      const { data: current } = await supabaseAdmin
        .from(TABLES.PAYMENTS)
        .select('id,status,paid_at')
        .eq('id', targetPayment.id)
        .maybeSingle();

      if (current && current.status === 'paid') {
        console.log(
          `[processPaymentWebhook] 🔒 Race condition — already paid | id=${targetPayment.id}`
        );
        return { success: true, alreadyPaid: true, payment: current };
      }

      return { success: false, error: 'concurrent_update', currentStatus: current && current.status };
    }

    return { success: true, payment: { ...targetPayment, status: newStatus } };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ============================================================
//  7️⃣ activateChildSubscription — تفعيل/تمديد الاشتراك
// ============================================================
// ✅ #08: Idempotent activation — يتطلب paymentId للربط الذري مع الدفعة
export async function activateChildSubscription({ paymentId, childId, plan, paymentType }) {
  if (!paymentId) {
    return { success: false, error: 'paymentId_required' };
  }

  try {
    // 1. Atomic lock: احجز activated_at للـ payment
    //    - لو نجح → إحنا أول واحد → كمّل التفعيل
    //    - لو 0 rows → في حد سبقنا → رجّع alreadyActivated
    const { data: locked, error: lockErr } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .update({ activated_at: nowUTC() })
      .eq('id', paymentId)
      .is('activated_at', null)
      .select('id, child_id, plan, type')
      .maybeSingle();

    if (lockErr) {
      return { success: false, error: lockErr.message };
    }

    if (!locked) {
      // لم نتمكن من القفل — إما اتقفلت أو الحدث حصل بالفعل
      const { data: check } = await supabaseAdmin
        .from(TABLES.PAYMENTS)
        .select('activated_at')
        .eq('id', paymentId)
        .maybeSingle();

      if (check && check.activated_at) {
        console.log(`[activateChildSubscription] alreadyActivated | payment=${paymentId}`);
        return { success: true, alreadyActivated: true, paymentId };
      }
      return { success: false, error: 'activation_locked' };
    }

    // 2. استخدم القيم من الـ payment (trusted) — ما نعتمدش على params العميل
    const finalChildId = String(locked.child_id || childId || '').trim();
    const finalPlan = String(locked.plan || plan || '').trim();
    const finalType = String(locked.type || paymentType || '').trim();

    const days = PLAN_DAYS[finalPlan];
    if (!days) {
      // Rollback
      await supabaseAdmin.from(TABLES.PAYMENTS).update({ activated_at: null }).eq('id', paymentId);
      return { success: false, error: 'invalid_plan' };
    }

    // 3. جيب الطفل
    const { data: child } = await supabaseAdmin
      .from(TABLES.CHILDREN)
      .select('*')
      .eq(COLS_CHILDREN.child_id, finalChildId)
      .maybeSingle();

    if (!child) {
      await supabaseAdmin.from(TABLES.PAYMENTS).update({ activated_at: null }).eq('id', paymentId);
      return { success: false, error: 'child_not_found' };
    }

    // 4. احسب تاريخ الانتهاء الجديد
    let baseDate;
    if (finalType === 'renewal' && child[COLS_CHILDREN.expiry_date]) {
      const currentExpiry = new Date(child[COLS_CHILDREN.expiry_date]);
      const today = new Date();
      baseDate = (currentExpiry > today) ? currentExpiry : today;
    } else {
      baseDate = new Date();
    }

    const newExpiry = new Date(baseDate.getTime() + days * 24 * 60 * 60 * 1000);
    const yyyy = newExpiry.getUTCFullYear();
    const mm = String(newExpiry.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(newExpiry.getUTCDate()).padStart(2, '0');
    const expiryStr = `${yyyy}-${mm}-${dd}T00:00:00.000Z`;

    const updates = {
      [COLS_CHILDREN.plan]: finalPlan,
      [COLS_CHILDREN.status]: 'active',
      [COLS_CHILDREN.expiry_date]: expiryStr,
      [COLS_CHILDREN.payment_status]: 'confirmed'
    };

    // 5. حدّث الطفل
    const { error: childErr } = await supabaseAdmin
      .from(TABLES.CHILDREN)
      .update(updates)
      .eq(COLS_CHILDREN.child_id, finalChildId);

    if (childErr) {
      // Rollback payment activation
      await supabaseAdmin.from(TABLES.PAYMENTS).update({ activated_at: null }).eq('id', paymentId);
      return { success: false, error: childErr.message };
    }

    console.log(`✅ [activateChildSubscription] ${finalChildId} → ${finalPlan} (${finalType}) | new expiry: ${expiryStr}`);
    return { success: true, newExpiry: expiryStr, paymentId };

  } catch (e) {
    // Rollback best-effort
    try {
      await supabaseAdmin.from(TABLES.PAYMENTS).update({ activated_at: null }).eq('id', paymentId);
    } catch (e2) {}
    return { success: false, error: e.message };
  }
}

// ============================================================
//  🆕 #08: retryPendingActivations — cron retry للـ paid payments غير المفعّلة
//  - يُستدعى من handleCleanup (كل 15 دقيقة)
//  - يعيد المحاولة للـ payments: status='paid' AND activated_at IS NULL
//  - grace period: 2 دقيقة بعد آخر حدث (paid_at أو created_at)
//  - حد أقصى: 30 يوم (ما نعيدش محاولة لدفعات قديمة)
//  - cap: 50 payment في كل run
// ============================================================
export async function retryPendingActivations() {
  try {
    const { data: payments, error } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('id, child_id, plan, type, paid_at, created_at')
      .eq('status', 'paid')
      .is('activated_at', null)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      console.error('[retryPendingActivations] query error:', error.message);
      return { success: false, error: error.message };
    }

    // Client-side filter: grace period + max age
    const twoMinAgo = Date.now() - 2 * 60 * 1000;
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const eligible = (payments || []).filter(p => {
      const eventTime = new Date(p.paid_at || p.created_at).getTime();
      return eventTime < twoMinAgo && eventTime > thirtyDaysAgo;
    });

    if (eligible.length === 0) {
      return { success: true, retried: 0, activated: 0, failed: 0 };
    }

    let activated = 0;
    let failed = 0;
    const failures = [];

    for (const p of eligible) {
      const result = await activateChildSubscription({
        paymentId: p.id,
        childId: p.child_id,
        plan: p.plan,
        paymentType: p.type
      });

      if (result.success) {
        if (result.alreadyActivated) {
          // حد تاني سبقنا — مش مشكلة
          continue;
        }
        activated++;
        console.log(`✅ [retryPendingActivations] Activated payment ${p.id} | child=${p.child_id} | expiry=${result.newExpiry}`);

        // إرسال إيميل لو لم يُرسل بعد (best-effort)
        try {
          const { sendClientEmail } = await import('../email/brevo.js');
          const { data: child } = await supabaseAdmin
            .from(TABLES.CHILDREN)
            .select('*')
            .eq(COLS_CHILDREN.child_id, p.child_id)
            .maybeSingle();

          if (child && child[COLS_CHILDREN.email_sent] !== 'تم') {
            const email = String(child[COLS_CHILDREN.email_code] || '').trim();
            if (email) {
              const qrUrl = String(child[COLS_CHILDREN.qr_code_pics] || '').trim();
              const childLink = String(child[COLS_CHILDREN.child_link] || '').trim();
              const emailResult = await sendClientEmail(email, p.child_id, childLink, qrUrl, 'active', 'confirmed');
              if (emailResult.success) {
                await supabaseAdmin
                  .from(TABLES.CHILDREN)
                  .update({ [COLS_CHILDREN.email_sent]: 'تم' })
                  .eq(COLS_CHILDREN.child_id, p.child_id);
              }
            }
          }
        } catch (emailErr) {
          console.warn(`[retryPendingActivations] email failed for ${p.child_id}:`, emailErr.message);
        }

        // إشعار الأسرة
        try {
          const { notifyFamily } = await import('../notify.js');
          await notifyFamily({
            childID: p.child_id,
            eventType: 'child_update',
            eventData: { changedFields: ['تم تجديد الاشتراك بنجاح'] }
          });
        } catch (e) {}
      } else {
        failed++;
        failures.push({ paymentId: p.id, childId: p.child_id, error: result.error });
        console.error(`❌ [retryPendingActivations] Failed payment ${p.id} | child=${p.child_id} | error=${result.error}`);
      }
    }

    return {
      success: true,
      retried: eligible.length,
      activated,
      failed,
      failures: failures.slice(0, 10)
    };

  } catch (e) {
    console.error('[retryPendingActivations] exception:', e.message);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  8️⃣ hasScanLogs — فحص وجود أي مسح QR لطفل (أي وقت)
// ============================================================
export async function hasScanLogs(childID) {
  try {
    const { count, error } = await supabaseAdmin
      .from(TABLES.SCAN_LOGS)
      .select('child_id', { count: 'exact', head: true })
      .eq('child_id', childID);
    if (error) return false;
    return (count || 0) > 0;
  } catch (e) {
    return false;
  }
}

// ============================================================
//  9️⃣ getChildPaymentsWithEligibility — مدفوعات الطفل + الأهلية
//  تُستخدم في لوحة الأدمن لعرض المدفوعات + زر الاسترداد
// ============================================================
export async function getChildPaymentsWithEligibility(childID) {
  try {
    if (!childID) return { success: false, error: 'missing_child_id' };

    // جلب بيانات الطفل لمعرفة scan_count
    const { data: child } = await supabaseAdmin
      .from(TABLES.CHILDREN)
      .select('scan_count')
      .eq(COLS_CHILDREN.child_id, childID)
      .maybeSingle();

    const scanCount = child ? (parseInt(child.scan_count || 0, 10)) : 0;

    const { data: payments, error } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('*')
      .eq('child_id', childID)
      .order('created_at', { ascending: false });

    if (error) return { success: false, error: error.message };

    const enriched = (payments || []).map(function (p) {
      const paidAt = p.paid_at || p.created_at;
      const paidAtMs = paidAt ? new Date(paidAt).getTime() : null;
      const days = paidAtMs ? Math.floor((Date.now() - paidAtMs) / 86400000) : null;
      const isAfter14Days = paidAtMs ? (Date.now() - paidAtMs) > (14 * 24 * 60 * 60 * 1000) : false;

      let eligible = false;
      let reason = '';

      if (p.status === 'refunded') {
        reason = 'already_refunded';
      } else if (p.status === 'refunding') {
        reason = 'refund_in_progress';
      } else if (p.status !== 'paid') {
        reason = 'not_paid';
      } else if (scanCount > 10) {
        reason = 'service_used';
      } else if (isAfter14Days) {
        reason = 'after_14_days';
      } else {
        eligible = true;
      }

      return {
        id: p.id,
        child_id: p.child_id,
        amount_cents: p.amount_cents,
        amount_egp: (p.amount_cents || 0) / 100,
        currency: p.currency || 'EGP',
        status: p.status,
        type: p.type,
        plan: p.plan,
        created_at: p.created_at,
        paid_at: p.paid_at,
        refunded_at: p.refunded_at,
        refund_reason: p.refund_reason,
        refund_admin: p.refund_admin,
        daysSincePaid: days,
        eligible: eligible,
        ineligibleReason: reason
      };
    });

    return {
      success: true,
      scanCount: scanCount,
      payments: enriched
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// ============================================================
//  🔟 refundPayment — تأكيد الاسترداد (تحديث DB + إشعارات)
//  خطوات:
//    1. فحص الأهلية (paid + <=14 يوم + scan_count <= 10)
//    2. تحديث حالة الدفع إلى refunded
//    3. تحديث حالة الطفل إلى refunded
// ============================================================
export async function refundPayment({ childID, paymentId, reason, adminUsername, skipScanCheck }) {
  try {
    // 0. تحقق من المدخلات
    if (!childID || !paymentId) {
      return { success: false, error: 'missing_params' };
    }
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 10) {
      return {
        success: false,
        error: 'reason_too_short',
        message: 'السبب يجب أن يكون 10 أحرف على الأقل'
      };
    }

    // 1. جيب الـ payment
    const { data: payment, error: fetchErr } = await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .select('*')
      .eq('id', paymentId)
      .eq('child_id', childID)
      .maybeSingle();

    if (fetchErr) return { success: false, error: 'db_error', detail: fetchErr.message };
    if (!payment) return { success: false, error: 'payment_not_found' };

    if (payment.status === 'refunded') {
      return { success: false, error: 'already_refunded' };
    }
    if (payment.status !== 'paid' && payment.status !== 'refunding') {
      return { success: false, error: 'not_paid', currentStatus: payment.status };
    }

    //    - days <= 14 → مؤهل (خلال الفترة)
    //    - days > 14  → مرفوض (انقضت الفترة)
    const paidAt = payment.paid_at || payment.created_at;
    const paidAtMs = paidAt ? new Date(paidAt).getTime() : null;
    const daysSincePaid = paidAtMs ? Math.floor((Date.now() - paidAtMs) / 86400000) : 999;
    const isAfter14Days = paidAtMs ? (Date.now() - paidAtMs) > (14 * 24 * 60 * 60 * 1000) : true;
    if (isAfter14Days) {
      return { success: false, error: 'after_14_days', daysSincePaid: daysSincePaid };
    }

    // 3. فحص ScanCount (إلا لو super_admin فعّل override)
    if (!skipScanCheck) {
      const { data: child } = await supabaseAdmin
        .from(TABLES.CHILDREN)
        .select('scan_count')
        .eq(COLS_CHILDREN.child_id, childID)
        .maybeSingle();
        
      const scanCount = child ? (parseInt(child.scan_count || 0, 10)) : 0;

      if (scanCount > 10) {
        return {
          success: false,
          error: 'service_used',
          message: 'تم تجاوز الحد الأقصى للمسحات (10) — غير مؤهل للاسترداد'
        };
      }
    } else {
      console.log(`⚠️ [refundPayment] SCAN CHECK SKIPPED (override) — ${childID} | admin: ${adminUsername}`);
    }

    // 4. حدّث الـ payment كـ refunded
    await supabaseAdmin
      .from(TABLES.PAYMENTS)
      .update({
        status: 'refunded',
        refunded_at: nowUTC(),
        refund_reason: cleanReason,
        refund_admin: adminUsername || null
      })
      .eq('id', paymentId);

    // 5. ألغي اشتراك الطفل (حذف منطقي)
    await supabaseAdmin
      .from(TABLES.CHILDREN)
      .update({
        [COLS_CHILDREN.status]: 'refunded',
        [COLS_CHILDREN.expiry_date]: null,
        [COLS_CHILDREN.payment_status]: 'refunded'
      })
      .eq(COLS_CHILDREN.child_id, childID);

    console.log(`✅ [refundPayment] ${childID} | Status: refunded | admin=${adminUsername}`);

    // 6. إشعار الأسرة (best-effort)
    try {
      const { notifyFamily } = await import('../notify.js');
      await notifyFamily({
        childID: childID,
        eventType: 'refund_completed',
        eventData: {
          amount: (payment.amount_cents || 0) / 100,
          currency: payment.currency || 'EGP',
          plan: payment.plan,
          reason: cleanReason
        }
      });
    } catch (e) {
      console.warn('[refundPayment] notifyFamily failed:', e.message);
    }

    return {
      success: true,
      amountEGP: (payment.amount_cents || 0) / 100,
      refundedAt: nowUTC(),
      childID: childID,
      newChildStatus: 'refunded'
    };

  } catch (e) {
    console.error('[refundPayment] exception:', e.message, e.stack);
    return { success: false, error: e.message };
  }
}

// ============================================================
//  Exports
// ============================================================
export { PLAN_PRICES, PLAN_DAYS };