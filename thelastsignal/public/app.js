const BASE_URL = "";

// ---- Admin authentication helpers ----

async function checkAdminSession() {
    try {
        const response = await fetch(`${BASE_URL}/api/admin/session`);
        if (response.ok) {
            const data = await response.json();
            return data.authenticated === true;
        }
        return false;
    } catch (error) {
        console.error("Session check failed:", error);
        return false;
    }
}

async function showAdmin() {
    const authenticated = await checkAdminSession();
    const adminSection = document.getElementById("admin");
    const adminMsg = document.getElementById("adminMsg");

    if (!authenticated) {
        adminSection.classList.remove("hidden");
        adminMsg.textContent = "";
        adminMsg.className = "feedback";
        return;
    }

    adminSection.classList.remove("hidden");
    adminMsg.textContent = "";
    await loadParticipantCount();
}

async function adminLogin() {
    const adminPin = document.getElementById("adminPin");
    const adminMsg = document.getElementById("adminMsg");
    const password = adminPin ? adminPin.value : "";

    if (!password) {
        adminMsg.textContent = "Please enter the organiser password.";
        adminMsg.className = "feedback bad";
        return;
    }

    try {
        const response = await fetch(`${BASE_URL}/api/admin/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password })
        });

        const data = await response.json();

        if (response.ok) {
            adminMsg.textContent = "Authenticated. Welcome, organiser.";
            adminMsg.className = "feedback good";
            if (adminPin) adminPin.value = "";
            await showAdmin();
        } else {
            adminMsg.textContent = data.error || "Incorrect organiser password.";
            adminMsg.className = "feedback bad";
        }
    } catch (error) {
        adminMsg.textContent = "Unable to complete organiser login.";
        adminMsg.className = "feedback bad";
    }
}

// ---- Participant count ----

async function loadParticipantCount() {
    const countEl = document.getElementById("participantCount");
    if (!countEl) return;

    try {
        const response = await fetch(`${BASE_URL}/api/admin/participants`);
        if (response.ok) {
            const data = await response.json();
            countEl.textContent = `Registered participants: ${data.count || 0}`;
        } else {
            countEl.textContent = "Unable to load participant count.";
        }
    } catch (error) {
        countEl.textContent = "Unable to load participant count.";
    }
}

// ---- Organiser report ----

async function loadReport() {
    const reportEl = document.getElementById("report");
    const adminMsg = document.getElementById("adminMsg");

    try {
        const response = await fetch(`${BASE_URL}/api/admin/participants`);
        if (response.ok) {
            const data = await response.json();
            reportEl.classList.remove("hidden");
            reportEl.innerHTML = `
                <div class="eyebrow">PARTICIPANT REPORT</div>
                <p class="muted">Total registered: ${data.count || 0}</p>
            `;
        } else {
            reportEl.classList.remove("hidden");
            reportEl.innerHTML = `<p class="feedback bad">Unable to load report.</p>`;
        }
    } catch (error) {
        reportEl.classList.remove("hidden");
        reportEl.innerHTML = `<p class="feedback bad">Unable to load report.</p>`;
    }
}

// ---- Participant reset ----

let resetPending = false;

function confirmResetParticipants() {
    const dialog = document.getElementById("resetConfirm");
    if (!dialog) return;

    resetPending = false;
    dialog.classList.remove("hidden");
    dialog.scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelReset() {
    const dialog = document.getElementById("resetConfirm");
    if (!dialog) return;
    resetPending = false;
    dialog.classList.add("hidden");
}

async function resetParticipants() {
    // Ignore clicks while a request is already in progress
    if (resetPending) return;

    resetPending = true;

    const dialog = document.getElementById("resetConfirm");
    const adminMsg = document.getElementById("adminMsg");

    try {
        const response = await fetch(`${BASE_URL}/api/admin/participants/reset`, {
            method: "POST"
        });

        const data = await response.json();

        if (response.ok) {
            adminMsg.textContent = data.message || "Participants reset successfully.";
            adminMsg.className = "feedback good";
            cancelReset();
            await loadParticipantCount();
        } else {
            adminMsg.textContent = data.error || "Reset failed.";
            adminMsg.className = "feedback bad";
            cancelReset();
        }
    } catch (error) {
        adminMsg.textContent = "Unable to reset participants.";
        adminMsg.className = "feedback bad";
        cancelReset();
    } finally {
        resetPending = false;
    }
}

// Expose functions globally for inline HTML onclick handlers
window.showAdmin = showAdmin;
window.adminLogin = adminLogin;
window.loadParticipantCount = loadParticipantCount;
window.confirmResetParticipants = confirmResetParticipants;
window.cancelReset = cancelReset;
window.resetParticipants = resetParticipants;
