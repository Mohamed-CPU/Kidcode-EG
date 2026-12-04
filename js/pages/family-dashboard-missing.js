// ================================================================
//  family-dashboard-missing.js - تبويب الإبلاغ عن اختفاء طفل
// ================================================================

(function() {
    'use strict';

    const form = document.getElementById('reportMissingForm');
    if (!form) return;

    const confirmCheck = document.getElementById('missConfirmCheck');
    const submitBtn = document.getElementById('submitMissingBtn');
    const messageEl = document.getElementById('reportMissingMessage');

    function checkFormValidity() {
        const clothes = document.getElementById('missClothes').value.trim();
        const gov = document.getElementById('missGovernorate').value.trim();
        const district = document.getElementById('missDistrict').value.trim();
        const landmark = document.getElementById('missLandmark').value.trim();
        
        if (clothes && gov && district && landmark && confirmCheck.checked) {
            submitBtn.disabled = false;
        } else {
            submitBtn.disabled = true;
        }
    }

    form.addEventListener('input', checkFormValidity);
    confirmCheck.addEventListener('change', checkFormValidity);

    form.addEventListener('submit', async function(e) {
        e.preventDefault();
        if (submitBtn.disabled) return;

        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جاري إرسال البلاغ...';
        messageEl.style.display = 'none';

        const payload = {
            clothes: document.getElementById('missClothes').value.trim(),
            governorate: document.getElementById('missGovernorate').value.trim(),
            district: document.getElementById('missDistrict').value.trim(),
            landmark: document.getElementById('missLandmark').value.trim()
        };

        try {
            // ✅ FD.apiCall يمرر الجلسة تلقائياً
            const result = await window.FD.apiCall('reportMissing', payload);

            if (result.success) {
                messageEl.className = 'fd-message success';
                messageEl.innerHTML = '✅ ' + (result.message || 'تم إرسال البلاغ بنجاح. سيظهر التنبيه الآن لمن يمسح كارت الطفل.');
                messageEl.style.display = 'block';
                form.reset();
                submitBtn.innerHTML = '<i class="fas fa-check"></i> تم الإرسال';
                
                // تحويل المستخدم لتبويب التقارير أو البيانات بعد النجاح
                setTimeout(() => {
                    document.querySelector('.nav-item[data-tab="data"]').click();
                }, 3000);

            } else {
                messageEl.className = 'fd-message error';
                messageEl.textContent = '❌ ' + (result.error || 'فشل إرسال البلاغ');
                messageEl.style.display = 'block';
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-bullhorn"></i> إطلاق بلاغ الاختفاء الآن';
            }
        } catch (err) {
            messageEl.className = 'fd-message error';
            messageEl.textContent = '⚠️ حدث خطأ في الاتصال، حاول مرة أخرى.';
            messageEl.style.display = 'block';
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fas fa-bullhorn"></i> إطلاق بلاغ الاختفاء الآن';
        }
    });

})();