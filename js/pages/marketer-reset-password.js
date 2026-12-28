// ================================================================
//  marketer-reset-password.js - تنفيذ إعادة تعيين كلمة السر
//  - verifyMarketerResetToken قبل عرض الفورم
//  - قوة كلمة السر (8+، حرف إنجليزي، رقم، رمز خاص، بدون عربية)
// ================================================================

// ============================================================
//  🔐 validatePasswordStrength — قوة كلمة السر (client-side)
//  مطابق للسيرفر: 8+ أحرف، حرف إنجليزي، رقم، رمز خاص، بدون عربية
// ============================================================
function validatePasswordStrength(pwd) {
    if (!pwd || typeof pwd !== 'string') {
        return { valid: false, errors: ['كلمة السر مطلوبة'] };
    }
    const errors = [];
    if (pwd.length < 8) errors.push('8 أحرف على الأقل');
    if (!/[A-Za-z]/.test(pwd)) errors.push('حرف إنجليزي واحد على الأقل');
    if (!/[0-9]/.test(pwd)) errors.push('رقم واحد على الأقل');
    if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/.test(pwd)) errors.push('رمز خاص (@ # $ % ! ...)');
    if (/[\u0600-\u06FF]/.test(pwd)) errors.push('بدون حروف عربية');
    return { valid: errors.length === 0, errors };
}

document.addEventListener('DOMContentLoaded', async function() {
    const urlParams = new URLSearchParams(window.location.search);
    const token = urlParams.get('token');

    const form = document.getElementById('resetForm');
    const newPass = document.getElementById('newPassword');
    const confirmPass = document.getElementById('confirmNewPassword');
    const btn = document.getElementById('resetBtn');
    const messageDiv = document.getElementById('resetMessage');

    const BTN_DEFAULT = '<i class="fas fa-save"></i> تعيين كلمة السر الجديدة';
    const BTN_LOADING = '<i class="fas fa-spinner fa-spin"></i> جاري التحقق...';
    const BTN_SUBMITTING = '<i class="fas fa-spinner fa-spin"></i> جاري التحديث...';

    // ============================================================
    //  1. لا يوجد توكن
    // ============================================================
    if (!token) {
        messageDiv.className = 'message error';
        messageDiv.textContent = '⚠️ رابط إعادة التعيين غير صالح. يرجى طلب رابط جديد.';
        messageDiv.style.display = 'block';
        btn.disabled = true;
        return;
    }

    // ============================================================
    //  2. تحقق من صلاحية التوكن قبل عرض الفورم (GET)
    // ============================================================
    btn.disabled = true;
    btn.innerHTML = BTN_LOADING;

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(function() { controller.abort(); }, 10000);

        let verifyResponse;
        try {
            verifyResponse = await fetch(
                '/api?action=verifyMarketerResetToken&token=' + encodeURIComponent(token),
                { cache: 'no-store', signal: controller.signal }
            );
        } finally {
            clearTimeout(timeoutId);
        }

        let verifyResult;
        try {
            verifyResult = await verifyResponse.json();
        } catch (e) {
            verifyResult = { valid: false, reason: 'server_error' };
        }

        if (!verifyResult || verifyResult.valid !== true) {
            const reason = verifyResult && verifyResult.reason;
            messageDiv.className = 'message error';
            messageDiv.style.display = 'block';

            if (reason === 'used') {
                // 🆕 Precise: token was used (found in last_used_reset_token)
                messageDiv.innerHTML =
                    '✅ <strong>تم استخدام الرابط بالفعل.</strong><br><br>' +
                    'في حالة عدم تغيير كلمة السر يرجى ' +
                    '<a href="/marketer-forgot-password.html" style="color:#22559F; font-weight:700; text-decoration:underline;">طلب رابط جديد</a>.';
            } else if (reason === 'not_found') {
                // 🆕 Now truly "not found" — never existed or old after another reset
                messageDiv.innerHTML =
                    '⚠️ <strong>الرابط غير صحيح أو غير موجود.</strong><br><br>' +
                    'يرجى ' +
                    '<a href="/marketer-forgot-password.html" style="color:#22559F; font-weight:700; text-decoration:underline;">طلب رابط جديد</a>.';
            } else if (reason === 'expired') {
                messageDiv.innerHTML =
                    '⏰ <strong>انتهت صلاحية الرابط.</strong><br><br>' +
                    'يرجى ' +
                    '<a href="/marketer-forgot-password.html" style="color:#22559F; font-weight:700; text-decoration:underline;">طلب رابط جديد</a>.';
            } else {
                messageDiv.innerHTML =
                    '⚠️ <strong>تعذر التحقق من الرابط.</strong><br><br>' +
                    'يرجى ' +
                    '<a href="/marketer-forgot-password.html" style="color:#22559F; font-weight:700; text-decoration:underline;">طلب رابط جديد</a>.';
            }

            btn.disabled = true;
            btn.innerHTML = BTN_DEFAULT;
            return;
        }

        // التوكن صالح → فعّل الفورم
        btn.disabled = false;
        btn.innerHTML = BTN_DEFAULT;

    } catch (err) {
        // Fail-open على خطأ الشبكة (POST سيرفض لو التوكن فعلاً غير صالح)
        console.error('verifyMarketerResetToken error:', err);
        btn.disabled = false;
        btn.innerHTML = BTN_DEFAULT;
    }

    // ============================================================
    //  3. إرسال الفورم (POST)
    // ============================================================
    form.addEventListener('submit', async function(e) {
        e.preventDefault();
        messageDiv.className = 'message';
        messageDiv.style.display = 'none';
        btn.disabled = true;
        btn.innerHTML = BTN_SUBMITTING;

        const password = newPass.value.trim();
        const confirm = confirmPass.value.trim();

        // قوة كلمة السر (client-side)
        const strength = validatePasswordStrength(password);
        if (!strength.valid) {
            messageDiv.className = 'message error';
            messageDiv.textContent = '⚠️ كلمة السر لا تحقق الشروط: ' + strength.errors.join(' • ');
            messageDiv.style.display = 'block';
            btn.disabled = false;
            btn.innerHTML = BTN_DEFAULT;
            newPass.focus();
            return;
        }

        if (password !== confirm) {
            messageDiv.className = 'message error';
            messageDiv.textContent = '⚠️ كلمة السر غير متطابقة مع تأكيدها.';
            messageDiv.style.display = 'block';
            btn.disabled = false;
            btn.innerHTML = BTN_DEFAULT;
            confirmPass.focus();
            return;
        }

        try {
            // H-85: 15s timeout + response.ok check
            const controller = new AbortController();
            const timeoutId = setTimeout(function() { controller.abort(); }, 15000);

            let response;
            try {
                response = await fetch('/api', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        action: 'resetPassword',
                        token: token,
                        newPassword: password,
                        confirmPassword: confirm
                    }),
                    signal: controller.signal
                });
            } finally {
                clearTimeout(timeoutId);
            }

            let result;
            try {
                result = await response.json();
            } catch (e) {
                result = { success: false, error: 'http_' + response.status };
            }

            if (!response.ok && !result.error) {
                result = { success: false, error: 'http_' + response.status };
            }

            if (result.success) {
                messageDiv.className = 'message success';
                messageDiv.innerHTML = '✅ ' + result.message;
                messageDiv.style.display = 'block';
                btn.innerHTML = '✅ تم التحديث';
                btn.disabled = true;
                form.reset();
                setTimeout(() => {
                    window.location.href = '/marketer-login.html';
                }, 3000);
            } else {
                messageDiv.className = 'message error';
                messageDiv.textContent = '❌ ' + (result.error || 'حدث خطأ.');
                messageDiv.style.display = 'block';
                btn.disabled = false;
                btn.innerHTML = BTN_DEFAULT;
            }
        } catch (err) {
            console.error(err);
            messageDiv.className = 'message error';
            messageDiv.textContent = '⚠️ حدث خطأ في الاتصال. حاول مرة أخرى.';
            messageDiv.style.display = 'block';
            btn.disabled = false;
            btn.innerHTML = BTN_DEFAULT;
        }
    });
});