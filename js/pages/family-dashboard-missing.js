// ================================================================
//  family-dashboard-missing.js - تبويب وضع الفقدان
// ================================================================

(function() {
    'use strict';

    const form = document.getElementById('reportMissingForm');
    const confirmCheck = document.getElementById('missConfirmCheck');
    const submitBtn = document.getElementById('submitMissingBtn');
    const messageEl = document.getElementById('reportMissingMessage');
    
    const formState = document.getElementById('missingFormState');
    const activeState = document.getElementById('missingActiveState');
    const stopBtn = document.getElementById('stopMissingBtn');
    const stopMsg = document.getElementById('stopMissingMessage');

    if (!form) return;

    // ============================================================
    //  التحقق من حالة البلاغ وعرض الشاشة المناسبة
    // ============================================================
    function checkMissingState(childData) {
        if (!childData) {
            const state = window.FD.getState();
            childData = state ? state.childData : null;
        }
        
        // إذا كانت البيانات لم تصل بعد، لا نفعل شيئاً (ننتظر الحدث)
        if (!childData) return;

        const hasActive = childData.hasActiveReport === true;

        if (hasActive) {
            formState.style.display = 'none';
            activeState.style.display = 'block';
        } else {
            activeState.style.display = 'none';
            formState.style.display = 'block';
        }
    }

    // 1. الاستماع لحدث اكتمال تحميل البيانات (عند التحديث)
    document.addEventListener('fd_child_data_loaded', function(e) {
        checkMissingState(e.detail);
    });

    // 2. الاستماع لحدث تغيير التبويبات (عند الضغط على التبويب)
    document.addEventListener('fd_tab_switched', function(e) {
        if (e.detail.tab === 'missing') {
            checkMissingState(e.detail.data);
        }
    });

    // ============================================================
    //  نموذج التفعيل
    // ============================================================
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
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جاري التفعيل...';
        messageEl.style.display = 'none';

        const payload = {
            clothes: document.getElementById('missClothes').value.trim(),
            governorate: document.getElementById('missGovernorate').value.trim(),
            district: document.getElementById('missDistrict').value.trim(),
            landmark: document.getElementById('missLandmark').value.trim()
        };

        try {
            const result = await window.FD.apiCall('reportMissing', payload);

            if (result.success) {
                messageEl.className = 'fd-message success';
                messageEl.innerHTML = '✅ ' + (result.message || 'تم تفعيل وضع الفقدان بنجاح.');
                messageEl.style.display = 'block';
                form.reset();
                submitBtn.innerHTML = '<i class="fas fa-check"></i> تم التفعيل';
                
                // تحديث الحالة المحلية
                const state = window.FD.getState();
                if (state.childData) {
                    state.childData.hasActiveReport = true;
                    checkMissingState(state.childData);
                }

            } else {
                messageEl.className = 'fd-message error';
                messageEl.textContent = '❌ ' + (result.error || 'فشل تفعيل وضع الفقدان');
                messageEl.style.display = 'block';
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-bullhorn"></i> تفعيل وضع الفقدان';
            }
        } catch (err) {
            messageEl.className = 'fd-message error';
            messageEl.textContent = '⚠️ حدث خطأ في الاتصال، حاول مرة أخرى.';
            messageEl.style.display = 'block';
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fas fa-bullhorn"></i> تفعيل وضع الفقدان';
        }
    });

    // ============================================================
    //  زر الإيقاف (تم العثور على الطفل)
    // ============================================================
    if (stopBtn) {
        stopBtn.addEventListener('click', async function() {
            // ✅ استخدام confirm العادي المتوافق مع المتصفح
            const ok = window.confirm('هل أنت متأكد أنك وجدت طفلك؟ سيتم إخفاء التنبيه الأحمر من صفحة الباحثين فوراً.');
            if (!ok) return;

            stopBtn.disabled = true;
            stopBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جاري الإيقاف...';
            if (stopMsg) stopMsg.style.display = 'none';

            try {
                const result = await window.FD.apiCall('cancelMissingReport', {});
                
                if (result.success) {
                    // 1. إظهار رسالة النجاح
                    if (stopMsg) {
                        stopMsg.className = 'fd-message success';
                        stopMsg.innerHTML = '✅ ' + (result.message || 'تم إيقاف التنبيه بنجاح. سيختفي من صفحة الباحثين.');
                        stopMsg.style.display = 'block';
                    }
                    
                    // 2. تحديث الحالة المحلية
                    const state = window.FD.getState();
                    if (state.childData) {
                        state.childData.hasActiveReport = false;
                    }

                    // 3. الانتظار ثانيتين لكي يرى المستخدم الرسالة، ثم التحويل لنموذج التفعيل
                    setTimeout(() => {
                        stopBtn.disabled = false;
                        stopBtn.innerHTML = '<i class="fas fa-check-circle"></i> تم العثور على الطفل - إيقاف التنبيه';
                        checkMissingState(); // هذه الدالة ستقرأ الحالة الجديدة وتظهر الفورم
                    }, 2000);

                } else {
                    if (stopMsg) {
                        stopMsg.className = 'fd-message error';
                        stopMsg.textContent = '❌ ' + (result.error || 'فشل الإيقاف');
                        stopMsg.style.display = 'block';
                    }
                    stopBtn.disabled = false;
                    stopBtn.innerHTML = '<i class="fas fa-check-circle"></i> تم العثور على الطفل - إيقاف التنبيه';
                }
            } catch (err) {
                if (stopMsg) {
                    stopMsg.className = 'fd-message error';
                    stopMsg.textContent = '⚠️ حدث خطأ في الاتصال، حاول مرة أخرى.';
                    stopMsg.style.display = 'block';
                }
                stopBtn.disabled = false;
                stopBtn.innerHTML = '<i class="fas fa-check-circle"></i> تم العثور على الطفل - إيقاف التنبيه';
            }
        });
    }

})();
