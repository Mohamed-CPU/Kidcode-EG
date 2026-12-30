// ================================================================
//  payment.js — صفحة إتمام الدفع (#07)
//  - تقرأ childID + plan من URL (من إيميل "يرجى إتمام الدفع")
//  - تستدعي createPaymobIntention
//  - تحوّل مباشرة لـ Paymob checkout
//  - Fallback: رسالة خطأ + retry
// ================================================================

(function() {
  'use strict';

  const params = new URLSearchParams(window.location.search);

  // ✅ #07 privacy: token مشفر (المسار الجديد) أو legacy childID + plan
  const token = (params.get('t') || '').trim();
  const childID = (params.get('childID') || '').trim().toUpperCase();
  const plan = (params.get('plan') || '').trim();

  const loadingEl = document.getElementById('paymentLoading');
  const errorEl = document.getElementById('paymentError');
  const errorMsgEl = document.getElementById('paymentErrorMessage');
  const retryBtn = document.getElementById('retryBtn');

  let isRedirecting = false;

  function showError(message) {
    if (loadingEl) loadingEl.style.display = 'none';
    if (errorEl) errorEl.style.display = 'block';
    if (errorMsgEl) errorMsgEl.textContent = message || 'تعذر إنشاء عملية الدفع';
  }

  function showLoading() {
    if (loadingEl) loadingEl.style.display = 'block';
    if (errorEl) errorEl.style.display = 'none';
  }

  async function initiatePayment() {
    if (isRedirecting) return;

    // ✅ مساران: token (جديد، مخفي) أو legacy childID + plan
    const hasToken = !!token;
    const hasLegacy = !!(childID && plan);

    if (!hasToken && !hasLegacy) {
      showError('رابط الدفع غير صالح أو ناقص — يرجى فتح الرابط من الإيميل مرة أخرى.');
      return;
    }

    showLoading();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(function() { controller.abort(); }, 20000);

      // ✅ إرسال token بدل childID+plan لو متاح
      const payload = hasToken
        ? { t: token }
        : { childID: childID, plan: plan };

      const res = await fetch('/api?action=createPaymobIntention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      const data = await res.json();

      // ✅ نجاح — تحويل مباشر لـ Paymob
      if (data.success && data.checkoutUrl) {
        isRedirecting = true;
        window.location.replace(data.checkoutUrl);
        return;
      }

      // ─── معالجة الأخطاء المعروفة ───
      if (data.error === 'invalid_payment_token') {
        showError(data.message || 'رابط الدفع غير صالح أو انتهت صلاحيته. يرجى فتح الرابط من الإيميل مرة أخرى.');
        return;
      }
      if (data.error === 'payment_in_progress') {
        showError(data.message || 'لديك عملية دفع قيد المعالجة. يرجى المحاولة بعد دقيقة أو دقيقتين.');
        return;
      }
      if (data.error === 'child_not_found') {
        showError('لم يتم العثور على بيانات الطفل. يرجى التواصل مع الدعم.');
        return;
      }
      if (data.error === 'child_deleted') {
        showError('هذا الحساب تم حذفه — لا يمكن إتمام الدفع. تواصل مع الدعم.');
        return;
      }
      if (data.error === 'invalid_plan') {
        showError('الباقة المختارة غير صالحة. يرجى فتح الرابط من الإيميل مرة أخرى.');
        return;
      }
      if (data.error === 'rate_limited') {
        showError('تم تجاوز الحد المسموح. يرجى المحاولة بعد قليل.');
        return;
      }
      if (data.error === 'intention_failed') {
        showError('تعذر إنشاء عملية الدفع من مزود الخدمة. يرجى المحاولة مرة أخرى.');
        return;
      }

      // ─── خطأ عام ───
      showError(data.message || data.error || 'تعذر إنشاء عملية الدفع. حاول مرة أخرى.');

    } catch (e) {
      if (e && e.name === 'AbortError') {
        showError('انتهت مهلة الاتصال. يرجى التحقق من الإنترنت والمحاولة مرة أخرى.');
      } else {
        console.error('❌ [payment.js] error:', e);
        showError('تعذر الاتصال بالخادم. يرجى التحقق من الإنترنت والمحاولة مرة أخرى.');
      }
    }
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', function() {
      isRedirecting = false;
      initiatePayment();
    });
  }

  // بدء تلقائي عند فتح الصفحة
  initiatePayment();

  console.log('✅ [payment.js] loaded |', token ? 'token mode' : ('legacy mode | childID=' + childID + ' | plan=' + plan));
})();