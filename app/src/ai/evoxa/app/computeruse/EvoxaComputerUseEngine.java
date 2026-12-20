/*
 * EVOXA 10.0 — Central Native Computer Use Engine
 * Coordinates perception, semantic grounding, independent safety gating, execution,
 * post-action verification, floating Skydive HUD/annotations, and Emergency Stop.
 */
package ai.evoxa.app.computeruse;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Build;
import android.provider.Settings;
import android.util.DisplayMetrics;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import ai.evoxa.app.AssistTriggerActivity;
import ai.evoxa.app.EvoxaA11yService;
import ai.evoxa.app.EvoxaService;
import ai.evoxa.app.capabilities.AppControlManager;
import ai.evoxa.app.capabilities.CapabilityPermissionsChecker;
import ai.evoxa.app.capabilities.CapabilityResult;

public final class EvoxaComputerUseEngine {

    private static volatile boolean sRequireConfirmations = true;
    private static volatile boolean sAnnotationsEnabled = true;
    private static volatile boolean sShowHud = true;
    private static volatile boolean sAskBeforeSend = true;
    private static volatile int sVerifyWaitMs = 450;

    private EvoxaComputerUseEngine() { }

    public static void configure(JSONObject cfg) {
        if (cfg == null) return;
        if (cfg.has("requireConfirmations")) sRequireConfirmations = cfg.optBoolean("requireConfirmations", true);
        if (cfg.has("annotationsEnabled")) sAnnotationsEnabled = cfg.optBoolean("annotationsEnabled", true);
        if (cfg.has("showHud")) sShowHud = cfg.optBoolean("showHud", true);
        if (cfg.has("askBeforeSend")) sAskBeforeSend = cfg.optBoolean("askBeforeSend", true);
        if (cfg.has("captureEdgePx")) EvoxaScreenCaptureEngine.get().setMaxEdge(cfg.optInt("captureEdgePx", 768));
        if (cfg.has("captureIntervalMs")) EvoxaScreenCaptureEngine.get().setMinIntervalMs(cfg.optLong("captureIntervalMs", 700L));
        if (cfg.has("verifyWaitMs")) sVerifyWaitMs = Math.max(150, Math.min(2000, cfg.optInt("verifyWaitMs", 450)));
    }

    public static CapabilityResult dispatch(Context ctx, String tool, JSONObject args) {
        if (args == null) args = new JSONObject();
        try {
            if ("cu_configure".equals(tool)) {
                configure(args);
                return CapabilityResult.success("Computer Use configuration updated.", CapabilityResult.data("status", statusJson(ctx)));
            }
            if ("cu_status".equals(tool)) {
                return CapabilityResult.success("Computer Use diagnostics ready.", CapabilityResult.data("computerUse", statusJson(ctx)));
            }
            if ("cu_inspect".equals(tool)) {
                return inspect(ctx, args.optBoolean("includeScreenshot", false));
            }
            if ("cu_wait_settle".equals(tool)) {
                return waitForUiSettle(ctx, args.optString("package", ""),
                        args.optBoolean("needEditable", false),
                        args.optInt("timeoutMs", 2800));
            }
            if ("cu_begin_task".equals(tool)) {
                EvoxaTaskOrchestrator.get().beginTask(
                        args.optString("instruction", ""),
                        args.optString("intent", ""),
                        args.optString("package", ""),
                        args.optString("app", ""),
                        null);
                return CapabilityResult.success("Task session initialized.",
                        CapabilityResult.data("session", EvoxaTaskOrchestrator.get().getState().toJson()));
            }
            if ("cu_find".equals(tool)) {
                return findElement(ctx, args.optString("target", ""),
                        args.optBoolean("editable", false), args.optBoolean("clickable", false));
            }
            if ("cu_execute".equals(tool)) {
                return execute(ctx, args);
            }
            if ("cu_lock_task".equals(tool)) {
                String pkg = args.optString("package", "");
                String app = args.optString("app", "");
                String goal = args.optString("goal", "");
                EvoxaTaskOrchestrator.get().lockToApp(pkg, app, goal);
                syncHud(ctx, "Locked", app.isEmpty() ? pkg : app);
                return CapabilityResult.success("Task context locked to " + (app.isEmpty() ? pkg : app),
                        CapabilityResult.data("session", EvoxaTaskOrchestrator.get().getState().toJson()));
            }
            if ("cu_unlock_task".equals(tool)) {
                EvoxaTaskOrchestrator.get().clearTaskLock();
                EvoxaOverlayHud.get().dismissAll();
                return CapabilityResult.success("Task context cleared.",
                        CapabilityResult.data("session", EvoxaTaskOrchestrator.get().getState().toJson()));
            }
            if ("cu_stop".equals(tool)) {
                return emergencyStop(ctx, args.optString("reason", "User requested Emergency Stop"));
            }
            if ("cu_pause".equals(tool)) {
                EvoxaTaskOrchestrator.get().setPaused(true);
                syncHud(ctx, "Paused", EvoxaTaskOrchestrator.get().getState().activeGoal);
                return CapabilityResult.success("Computer Use paused.");
            }
            if ("cu_resume".equals(tool)) {
                EvoxaTaskOrchestrator.get().setPaused(false);
                syncHud(ctx, "Observing", EvoxaTaskOrchestrator.get().getState().activeGoal);
                return CapabilityResult.success("Computer Use resumed.");
            }
            if ("cu_approve_confirm".equals(tool)) {
                String tok = args.optString("bindingToken", "");
                EvoxaTaskOrchestrator.get().approveBindingToken(tok);
                return CapabilityResult.success("Confirmation token recorded.", CapabilityResult.data("bindingToken", tok));
            }
            if ("cu_annotate".equals(tool)) {
                return annotate(ctx, args);
            }
            if ("cu_clear_annotations".equals(tool)) {
                EvoxaOverlayHud.get().clearAnnotations();
                return CapabilityResult.success("Annotations cleared.");
            }
            if ("cu_hud_update".equals(tool)) {
                boolean show = args.optBoolean("visible", true);
                if (!show) {
                    EvoxaOverlayHud.get().dismissAll();
                    return CapabilityResult.success("HUD dismissed.");
                }
                syncHud(ctx, args.optString("state", "Observing"), args.optString("detail", ""));
                return CapabilityResult.success("HUD updated.");
            }
            if ("cu_start_projection".equals(tool)) {
                if (EvoxaScreenCaptureEngine.get().isProjectionActive()) {
                    return CapabilityResult.success("Continuous screen capture is already active.");
                }
                AssistTriggerActivity.launchSubRequest(ctx, AssistTriggerActivity.REQ_SKYDIVE_PROJECTION);
                return CapabilityResult.success("Requested live MediaProjection permission from user.");
            }
            if ("cu_stop_projection".equals(tool)) {
                EvoxaScreenCaptureEngine.get().stopProjection("user_stopped");
                EvoxaService.stopProjectionService(ctx);
                return CapabilityResult.success("Screen projection stopped.");
            }
            if ("cu_screen_frame".equals(tool)) {
                return captureScreenFrame(ctx);
            }
            return CapabilityResult.failure("Unknown computer use tool: " + tool);
        } catch (Throwable t) {
            return CapabilityResult.failure("Computer Use error: " + (t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage()));
        }
    }

    public static CapabilityResult emergencyStop(Context ctx, String reason) {
        EvoxaTaskOrchestrator.get().requestEmergencyStop(reason);
        EvoxaA11yService.emergencyCancelAllGestures();
        EvoxaOverlayHud.get().clearAnnotations();
        EvoxaOverlayHud.get().dismissAll();
        EvoxaScreenCaptureEngine.get().stopProjection("emergency_stop");
        EvoxaService.stopProjectionService(ctx);
        return CapabilityResult.success("Computer Use stopped immediately: " + reason,
                CapabilityResult.data("status", statusJson(ctx)));
    }

    public static CapabilityResult inspect(Context ctx, boolean includeScreenshot) {
        if (!EvoxaA11yService.isConnected()) {
            return CapabilityResult.permissionRequired(
                    "ACCESSIBILITY",
                    Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "EVOXA Computer Use needs Accessibility Service enabled to inspect UI elements and navigate apps safely.");
        }
        EvoxaUIHierarchyInspector.ScreenSnapshot snap = EvoxaA11yService.inspectCurrentScreen();
        if (snap == null) {
            return CapabilityResult.failure("Could not inspect current screen window.");
        }
        EvoxaTaskOrchestrator.get().updateLatestSnapshot(snap);
        EvoxaScreenCaptureEngine.get().setSecureMasks(snap.secureRects);

        JSONObject payload = new JSONObject();
        try {
            payload.put("snapshot", snap.toJson(90));
            payload.put("promptTable", snap.toCompactPromptTable());
            payload.put("appGuidance", EvoxaAppKnowledge.guidanceFor(snap.foregroundPackage));
            payload.put("session", EvoxaTaskOrchestrator.get().getState().toJson());
            if (includeScreenshot) {
                String b64 = EvoxaScreenCaptureEngine.get().getLastFrameBase64();
                long ageMs = System.currentTimeMillis() - EvoxaScreenCaptureEngine.get().getLastFrameAtMs();
                if ((b64 == null || b64.isEmpty() || ageMs > 1800L) && Build.VERSION.SDK_INT >= 30) {
                    String shot = EvoxaA11yService.captureMaskedBitmapBase64(snap.secureRects, 768);
                    if (shot != null && !shot.isEmpty()) b64 = shot;
                }
                if (b64 != null && !b64.isEmpty()) {
                    payload.put("imageBase64", b64);
                    payload.put("imageMime", "image/jpeg");
                }
            }
        } catch (Exception ignored) { }

        return CapabilityResult.success("Screen inspected (" + snap.foregroundPackage + ", " + snap.elements.size() + " elements).",
                CapabilityResult.data("inspection", payload));
    }

    public static CapabilityResult findElement(Context ctx, String target, boolean editable, boolean clickable) {
        if (!EvoxaA11yService.isConnected()) {
            return CapabilityResult.permissionRequired("ACCESSIBILITY", Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "Enable EVOXA Accessibility Service to locate elements on screen.");
        }
        EvoxaUIHierarchyInspector.ScreenSnapshot snap = EvoxaA11yService.inspectCurrentScreen();
        EvoxaTaskOrchestrator.get().updateLatestSnapshot(snap);
        EvoxaElementMatcher.MatchResult m = EvoxaElementMatcher.findBest(snap, target, editable, clickable);
        JSONObject data = new JSONObject();
        try {
            data.put("match", m.toJson());
            data.put("foregroundPackage", snap != null ? snap.foregroundPackage : "");
        } catch (Exception ignored) { }
        return m.found
                ? CapabilityResult.success(m.diagnostic, CapabilityResult.data("result", data))
                : CapabilityResult.failure(m.diagnostic);
    }

    public static CapabilityResult execute(Context ctx, JSONObject rawCmd) {
        EvoxaTaskOrchestrator orch = EvoxaTaskOrchestrator.get();
        EvoxaTaskOrchestrator.SessionState st = orch.getState();

        if (st.stopRequested) {
            return CapabilityResult.failure("Action aborted: Emergency Stop is active.");
        }
        if (st.paused) {
            return CapabilityResult.failure("Execution is paused by user. Tap Resume or ask EVOXA to continue.");
        }

        ComputerUseProtocol.ActionCommand cmd = rawCmd.has("line")
                ? ComputerUseProtocol.parseLine(rawCmd.optString("line"), st.sessionId, st.lockedAppName, st.lockedPackage)
                : ComputerUseProtocol.fromJson(rawCmd, st.sessionId, st.lockedAppName, st.lockedPackage);

        if (cmd == null) {
            return CapabilityResult.failure("Invalid Computer Use command schema.");
        }

        if ("stop".equals(cmd.command)) {
            return emergencyStop(ctx, "Command stop executed");
        }
        if ("clear_annotation".equals(cmd.command)) {
            EvoxaOverlayHud.get().clearAnnotations();
            cmd.status = ComputerUseProtocol.Status.VERIFIED;
            return CapabilityResult.success("Annotations cleared.", CapabilityResult.data("command", cmd.toJson()));
        }
        if ("show_annotation".equals(cmd.command)) {
            return annotate(ctx, cmd.args);
        }

        // Launch app can operate directly via Intent/PackageManager
        if ("launch_app".equals(cmd.command)) {
            String app = cmd.args.optString("app", cmd.args.optString("package", cmd.targetApp));
            EvoxaUIHierarchyInspector.ScreenSnapshot before = EvoxaA11yService.isConnected()
                    ? EvoxaA11yService.inspectCurrentScreen() : null;
            CapabilityResult lr = AppControlManager.openApp(ctx, app);
            if (!lr.isSuccess()) {
                cmd.status = ComputerUseProtocol.Status.FAILED;
                cmd.detail = lr.message();
                orch.recordAction(cmd, null);
                return lr;
            }
            Object launchedPkgObj = lr.values().get("package");
            String launchedPkg = launchedPkgObj != null ? String.valueOf(launchedPkgObj) : "";
            Object launchedAppObj = lr.values().get("app");
            String launchedApp = launchedAppObj != null ? String.valueOf(launchedAppObj) : app;
            orch.lockToApp(launchedPkg, launchedApp, st.activeGoal);
            cmd.targetPackage = launchedPkg;
            cmd.targetApp = launchedApp;
            syncHud(ctx, "Executing", "Opened " + launchedApp);

            if (EvoxaA11yService.isConnected()) {
                // Poll cleanly up to 3.8s until target package comes to foreground with rendered nodes
                long deadline = System.currentTimeMillis() + 3800L;
                EvoxaUIHierarchyInspector.ScreenSnapshot after = null;
                while (System.currentTimeMillis() < deadline && !orch.getState().stopRequested) {
                    sleepQuiet(320L);
                    after = EvoxaA11yService.inspectCurrentScreen();
                    if (after != null && (launchedPkg.isEmpty() || launchedPkg.equals(after.foregroundPackage))
                            && !after.elements.isEmpty()) {
                        break;
                    }
                }
                if (after == null) after = EvoxaA11yService.inspectCurrentScreen();
                orch.updateLatestSnapshot(after);
                EvoxaActionVerifier.VerificationOutcome v = EvoxaActionVerifier.verify(cmd, true, before, after, "");
                cmd.status = v.status;
                cmd.detail = v.evidence.isEmpty() ? v.failureReason : v.evidence;
                orch.recordAction(cmd, v);
                if (v.verified) orch.transition(EvoxaTaskOrchestrator.TaskState.OBSERVE_INITIAL_SCREEN, v.evidence);
                return CapabilityResult.success(lr.message(),
                        CapabilityResult.data("command", cmd.toJson(), "verification", v.toJson(),
                                "snapshot", after != null ? after.toJson(80) : new JSONObject(),
                                "promptTable", after != null ? after.toCompactPromptTable() : ""));
            }
            cmd.status = ComputerUseProtocol.Status.API_ACCEPTED;
            orch.recordAction(cmd, null);
            return CapabilityResult.success(lr.message() + " (Enable Accessibility to inspect UI inside app)",
                    CapabilityResult.data("command", cmd.toJson()));
        }

        if (!EvoxaA11yService.isConnected()) {
            cmd.status = ComputerUseProtocol.Status.BLOCKED;
            return CapabilityResult.permissionRequired("ACCESSIBILITY", Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "EVOXA needs Accessibility Service enabled to perform \"" + cmd.command + "\" inside apps.");
        }

        EvoxaUIHierarchyInspector.ScreenSnapshot before = EvoxaA11yService.inspectCurrentScreen();
        orch.updateLatestSnapshot(before);

        // Enforce locked app scope when executing UI interactions if target is explicit
        if (before != null && !st.lockedPackage.isEmpty()
                && !before.foregroundPackage.isEmpty()
                && !"ai.evoxa.app".equals(before.foregroundPackage)
                && !before.foregroundPackage.equals(st.lockedPackage)
                && ComputerUseProtocol.MUTATING_COMMANDS.contains(cmd.command)) {
            cmd.status = ComputerUseProtocol.Status.BLOCKED;
            return CapabilityResult.failure("Blocked: locked to " + st.lockedPackage + " but current app is " + before.foregroundPackage);
        }

        // Resolve target node dynamically before safety evaluation.
        // Taps run a ranked-candidate loop with post-tap verification: a tap is
        // only reported successful when the resulting screen proves it landed
        // on the requested element (not a search field, not an unselected tab).
        EvoxaUIHierarchyInspector.UiNodeSnapshot targetNode = resolveTargetNode(cmd, before);
        java.util.List<EvoxaUIHierarchyInspector.UiNodeSnapshot> clickCandidates = new java.util.ArrayList<>();
        boolean isClick = "click_element".equals(cmd.command);
        if (isClick && before != null) {
            String tgt = cmd.args.optString("target", "");
            if (cmd.args.has("elementId") && targetNode != null) {
                clickCandidates.add(targetNode);
            } else if (!tgt.isEmpty()) {
                EvoxaElementMatcher.MatchResult m = EvoxaElementMatcher.findBest(before, tgt, false, true);
                if (m != null && m.topCandidates != null) {
                    for (EvoxaElementMatcher.MatchCandidate c : m.topCandidates) {
                        if (clickCandidates.size() >= 3) break;
                        boolean dup = false;
                        for (EvoxaUIHierarchyInspector.UiNodeSnapshot e : clickCandidates) {
                            if (e.elementId == c.node.elementId) { dup = true; break; }
                        }
                        if (!dup) clickCandidates.add(c.node);
                    }
                }
            }
            if (clickCandidates.isEmpty() && targetNode != null) clickCandidates.add(targetNode);
            if (clickCandidates.isEmpty()) clickCandidates.add(null);
        } else {
            clickCandidates.add(targetNode);
        }

        for (int attempt = 0; attempt < clickCandidates.size(); attempt++) {
            if (isClick) targetNode = clickCandidates.get(attempt);

            // Independent Safety Gate!
            String expectedToken = EvoxaSafetyGuard.computeBindingToken(
                    before != null ? before.foregroundPackage : cmd.targetPackage,
                    cmd.args.optString("recipient", ""),
                    cmd.args.optString("message", ""),
                    cmd.command + ":" + (targetNode != null ? targetNode.combinedLabel() : ""));
            String approved = orch.approvedTokenOrEmpty(expectedToken);
            EvoxaSafetyGuard.Verdict verdict = EvoxaSafetyGuard.evaluate(
                    cmd, targetNode, before, sRequireConfirmations || sAskBeforeSend, approved);

            if (verdict.kind == EvoxaSafetyGuard.VerdictKind.DENY) {
                cmd.status = ComputerUseProtocol.Status.BLOCKED;
                cmd.detail = verdict.reason;
                orch.recordAction(cmd, null);
                return CapabilityResult.failure(verdict.reason);
            }
            if (verdict.kind == EvoxaSafetyGuard.VerdictKind.CONFIRM) {
                cmd.status = ComputerUseProtocol.Status.WAITING_FOR_USER;
                cmd.detail = verdict.reason;
                orch.setStatus("WaitingForUser");
                syncHud(ctx, "Confirm?", verdict.confirmationTitle);
                JSONObject confirmPayload = new JSONObject();
                try {
                    confirmPayload.put("requiresConfirmation", true);
                    confirmPayload.put("title", verdict.confirmationTitle);
                    confirmPayload.put("detail", verdict.confirmationDetail);
                    confirmPayload.put("bindingToken", verdict.bindingToken);
                    confirmPayload.put("command", cmd.toJson());
                    confirmPayload.put("targetElement", targetNode != null ? targetNode.toJson() : new JSONObject());
                } catch (Exception ignored) { }
                return CapabilityResult.failure(verdict.reason + " Confirmation needed: " + verdict.confirmationTitle,
                        CapabilityResult.data(
                                "requiresConfirmation", true,
                                "title", verdict.confirmationTitle,
                                "detail", verdict.confirmationDetail,
                                "bindingToken", verdict.bindingToken,
                                "confirmation", confirmPayload));
            }

            // Draw annotation highlight before acting when enabled
            if (sAnnotationsEnabled && targetNode != null && !targetNode.password) {
                highlightNodeBriefly(ctx, targetNode, before.secureRects, cmd.command);
            }

            syncHud(ctx, "Executing", cmd.command + (targetNode != null && !targetNode.labelOrDesc().isEmpty()
                    ? (": " + targetNode.labelOrDesc()) : ""));
            cmd.status = ComputerUseProtocol.Status.ATTEMPTED;

            boolean accepted = EvoxaA11yService.executeComputerUseAction(cmd, targetNode, before);
            if (!accepted) {
                if (attempt + 1 < clickCandidates.size()) continue;
                cmd.status = ComputerUseProtocol.Status.FAILED;
                cmd.detail = "Accessibility service refused or could not dispatch " + cmd.command
                        + (EvoxaA11yService.lastGestureError.isEmpty() ? "" : " (" + EvoxaA11yService.lastGestureError + ")");
                orch.recordAction(cmd, null);
                return CapabilityResult.failure(cmd.detail);
            }

            if (orch.getState().stopRequested) {
                cmd.status = ComputerUseProtocol.Status.CANCELLED;
                return CapabilityResult.failure("Cancelled by Emergency Stop.");
            }

            sleepQuiet("enter_text".equals(cmd.command) ? 280 : sVerifyWaitMs);
            EvoxaUIHierarchyInspector.ScreenSnapshot after = EvoxaA11yService.inspectCurrentScreen();
            // If screen transitioned into a transient empty/loading spinner frame, poll briefly for settle
            if (after != null && (after.hasLoadingSpinner || after.elements.size() <= 2)
                    && ("click_element".equals(cmd.command) || "submit_search".equals(cmd.command))) {
                long settleUntil = System.currentTimeMillis() + 1800L;
                while (System.currentTimeMillis() < settleUntil && !orch.getState().stopRequested) {
                    sleepQuiet(250L);
                    EvoxaUIHierarchyInspector.ScreenSnapshot fresh = EvoxaA11yService.inspectCurrentScreen();
                    if (fresh != null) {
                        after = fresh;
                        if (!fresh.hasLoadingSpinner && fresh.elements.size() > 2) break;
                    }
                }
            }
            orch.updateLatestSnapshot(after);
            String expected = cmd.args.optString("expect", cmd.args.optString("text", ""));
            EvoxaActionVerifier.VerificationOutcome verification =
                    EvoxaActionVerifier.verify(cmd, true, before, after, expected);
            String tgtText = cmd.args.optString("target", "");
            boolean wrongField = landedOnWrongField(tgtText, after);
            boolean focusOk = "focus_element".equals(cmd.command) && after != null
                    && after.focusedElementRef != null && !after.focusedElementRef.isEmpty();
            boolean acceptable = (verification.verified
                    || verification.status == ComputerUseProtocol.Status.UI_CHANGED
                    || focusOk)
                    && !wrongField
                    && tabSelectionOk(tgtText, after);
            cmd.status = verification.status;
            cmd.detail = verification.evidence.isEmpty() ? verification.failureReason : verification.evidence;
            orch.recordAction(cmd, verification);
            syncHud(ctx, verification.verified ? "Verified" : "Observing",
                    after != null ? after.foregroundPackage : "");

            if (acceptable) {
                String method = EvoxaA11yService.lastDispatchMethod;
                return CapabilityResult.success(cmd.detail + (method.isEmpty() ? "" : " [" + method + "]"),
                        CapabilityResult.data(
                                "success", true,
                                "screenChanged", true,
                                "method", method,
                                "command", cmd.toJson(),
                                "verification", verification.toJson(),
                                "snapshot", after != null ? after.toJson(80) : new JSONObject(),
                                "promptTable", after != null ? after.toCompactPromptTable() : ""));
            }
            if (attempt + 1 < clickCandidates.size()) {
                // Miss (wrong field focused / unverified): back out and try the
                // next ranked candidate on a fresh snapshot instead of lying.
                if (wrongField) {
                    try { AppControlManager.navigate(ctx, "back"); } catch (Throwable ignored) { }
                    sleepQuiet(300);
                }
                EvoxaUIHierarchyInspector.ScreenSnapshot freshBefore = EvoxaA11yService.inspectCurrentScreen();
                if (freshBefore != null) {
                    before = freshBefore;
                    orch.updateLatestSnapshot(before);
                }
                continue;
            }
            return CapabilityResult.failure(
                    "Action dispatched but could not be verified on screen"
                            + (cmd.detail != null && !cmd.detail.isEmpty() ? ": " + cmd.detail : ".")
                            + (EvoxaA11yService.lastGestureError.isEmpty() ? "" : " [" + EvoxaA11yService.lastGestureError + "]"),
                    CapabilityResult.data(
                            "success", false,
                            "screenChanged", false,
                            "method", EvoxaA11yService.lastDispatchMethod,
                            "command", cmd.toJson(),
                            "verification", verification.toJson(),
                            "snapshot", after != null ? after.toJson(80) : new JSONObject(),
                            "promptTable", after != null ? after.toCompactPromptTable() : ""));
        }
        return CapabilityResult.failure("Action failed.");
    }

    private static boolean landedOnWrongField(String targetQuery, EvoxaUIHierarchyInspector.ScreenSnapshot after) {
        if (after == null) return false;
        String q = targetQuery == null ? "" : targetQuery.toLowerCase(java.util.Locale.ROOT);
        boolean fieldRelated = q.contains("search") || q.contains("field") || q.contains("input")
                || q.contains("type") || q.contains("box") || q.contains("composer");
        if (fieldRelated) return false;
        // Only a SEARCH field counts as wrong focus: landing a correctly-tapped
        // form (e.g. Add-profile name field) legitimately focuses an editor.
        EvoxaUIHierarchyInspector.UiNodeSnapshot fn = null;
        if (after.focusedElementRef != null && after.focusedElementRef.startsWith("#")) {
            try {
                fn = after.findByElementId(Integer.parseInt(after.focusedElementRef.substring(1)));
            } catch (Exception ignored) { }
        }
        if (fn != null) {
            if (!fn.editable) return false;
            String identity = ((fn.labelOrDesc() == null ? "" : fn.labelOrDesc()) + " "
                    + (fn.hint == null ? "" : fn.hint) + " " + fn.shortId() + " "
                    + (fn.role == null ? "" : fn.role)).toLowerCase(java.util.Locale.ROOT);
            return identity.contains("search");
        }
        return after.focusedFieldText != null
                && after.focusedFieldText.toLowerCase(java.util.Locale.ROOT).contains("search");
    }

    private static boolean tabSelectionOk(String targetQuery, EvoxaUIHierarchyInspector.ScreenSnapshot after) {
        if (after == null || targetQuery == null) return true;
        String t = targetQuery.trim().toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z ]", " ").trim();
        if (t.endsWith(" tab")) t = t.substring(0, t.length() - 4).trim();
        boolean tabWord = t.equals("chats") || t.equals("chat") || t.equals("updates") || t.equals("calls")
                || t.equals("call") || t.equals("communities") || t.equals("status") || t.equals("you");
        if (!tabWord) return true;
        boolean anyTab = false;
        for (EvoxaUIHierarchyInspector.UiNodeSnapshot n : after.elements) {
            String lbl = n.labelOrDesc() == null ? "" : n.labelOrDesc().trim().toLowerCase(java.util.Locale.ROOT);
            if (lbl.equals(t)) {
                anyTab = true;
                if (n.selected) return true;
            }
        }
        return !anyTab;
    }

    private static CapabilityResult waitForUiSettle(Context ctx, String targetPkg,
                                                    boolean needEditable, int timeoutMs) {
        if (!EvoxaA11yService.isConnected()) {
            return CapabilityResult.permissionRequired("ACCESSIBILITY", Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "Enable EVOXA Accessibility Service.");
        }
        int boundedMs = Math.max(400, Math.min(6000, timeoutMs));
        long deadline = System.currentTimeMillis() + boundedMs;
        EvoxaUIHierarchyInspector.ScreenSnapshot latest = null;
        EvoxaTaskOrchestrator orch = EvoxaTaskOrchestrator.get();
        while (System.currentTimeMillis() < deadline && !orch.getState().stopRequested) {
            latest = EvoxaA11yService.inspectCurrentScreen();
            if (latest != null) {
                boolean pkgOk = targetPkg == null || targetPkg.isEmpty()
                        || targetPkg.equals(latest.foregroundPackage);
                boolean editOk = !needEditable || hasEditableNode(latest);
                if (pkgOk && !latest.hasLoadingSpinner && !latest.elements.isEmpty() && editOk) {
                    break;
                }
            }
            sleepQuiet(220L);
        }
        if (latest == null) latest = EvoxaA11yService.inspectCurrentScreen();
        orch.updateLatestSnapshot(latest);
        return CapabilityResult.success("UI settle check complete.",
                CapabilityResult.data(
                        "snapshot", latest != null ? latest.toJson(80) : new JSONObject(),
                        "promptTable", latest != null ? latest.toCompactPromptTable() : ""));
    }

    private static boolean hasEditableNode(EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        if (snap == null || snap.elements == null) return false;
        for (int i = 0; i < snap.elements.size(); i++) {
            if (snap.elements.get(i).editable) return true;
        }
        return false;
    }

    private static EvoxaUIHierarchyInspector.UiNodeSnapshot resolveTargetNode(
            ComputerUseProtocol.ActionCommand cmd,
            EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        if (snap == null || cmd == null) return null;
        if (cmd.args.has("elementId")) {
            EvoxaUIHierarchyInspector.UiNodeSnapshot byId = snap.findByElementId(cmd.args.optInt("elementId", -1));
            if (byId != null) {
                String tgt = cmd.args.optString("target", "");
                // Element ids are per-snapshot: if the screen changed since the
                // id was issued, #N now points at a DIFFERENT node. Trust the id
                // only when its label still matches the requested target.
                if (tgt.isEmpty()) return byId;
                String lbl = byId.combinedLabel() == null ? "" : byId.combinedLabel().toLowerCase(java.util.Locale.ROOT);
                String[] parts = tgt.toLowerCase(java.util.Locale.ROOT).split("[^a-z0-9]+");
                boolean labelMatches = false;
                for (String part : parts) {
                    if (part.length() >= 3 && lbl.contains(part)) { labelMatches = true; break; }
                }
                if (labelMatches) return byId;
            }
        }
        String target = cmd.args.optString("target", "");
        if (!target.isEmpty()) {
            boolean needEdit = "enter_text".equals(cmd.command) || "focus_element".equals(cmd.command);
            boolean needClick = "click_element".equals(cmd.command);
            EvoxaElementMatcher.MatchResult m = EvoxaElementMatcher.findBest(snap, target, needEdit, needClick);
            if (m.found) return m.best;
        }
        if ("enter_text".equals(cmd.command) || "submit_search".equals(cmd.command)) {
            if (!snap.focusedElementRef.isEmpty() && snap.focusedElementRef.startsWith("#")) {
                return snap.findByElementId(Integer.parseInt(snap.focusedElementRef.substring(1)));
            }
            for (int i = 0; i < snap.elements.size(); i++) {
                if (snap.elements.get(i).editable) return snap.elements.get(i);
            }
        }
        return null;
    }

    private static CapabilityResult annotate(Context ctx, JSONObject args) {
        if (!sAnnotationsEnabled) {
            return CapabilityResult.success("Annotations disabled in settings.");
        }
        boolean a11y = EvoxaA11yService.isConnected();
        if (!EvoxaOverlayHud.get().canShowOverlay(ctx, a11y)) {
            return CapabilityResult.permissionRequired("OVERLAY", Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    "Allow Display over other apps or enable Accessibility Service to draw visual annotations.");
        }
        DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
        int sw = Math.max(360, dm.widthPixels);
        int sh = Math.max(640, dm.heightPixels);
        EvoxaUIHierarchyInspector.ScreenSnapshot snap = EvoxaTaskOrchestrator.get().getLatestSnapshot();

        List<EvoxaOverlayHud.AnnotationItem> list = new ArrayList<>();
        EvoxaOverlayHud.AnnotationItem item = new EvoxaOverlayHud.AnnotationItem();
        item.shape = args.optString("shape", "box").toLowerCase(Locale.ROOT);
        item.label = args.optString("label", "");
        item.stepNum = args.optInt("step", 1);
        long durMs = Math.max(800L, Math.min(12000L, args.optLong("durationMs", 4500L)));
        item.expiresAtMs = System.currentTimeMillis() + durMs;

        if (args.has("elementId") && snap != null) {
            EvoxaUIHierarchyInspector.UiNodeSnapshot n = snap.findByElementId(args.optInt("elementId", -1));
            if (n != null) {
                item.x1 = n.left; item.y1 = n.top;
                item.x2 = n.right; item.y2 = n.bottom;
                if ("circle".equals(item.shape) || "step".equals(item.shape)) {
                    item.x1 = n.centerX();
                    item.y1 = n.centerY();
                    item.radius = Math.max(32, Math.max(n.width(), n.height()) / 2 + 10);
                }
            }
        } else {
            boolean norm = args.optBoolean("normalized", true);
            int x1 = args.optInt("x", args.optInt("x1", 500));
            int y1 = args.optInt("y", args.optInt("y1", 500));
            int x2 = args.optInt("x2", x1 + 80);
            int y2 = args.optInt("y2", y1 + 50);
            item.x1 = norm ? ComputerUseProtocol.normToPx(x1, sw) : x1;
            item.y1 = norm ? ComputerUseProtocol.normToPx(y1, sh) : y1;
            item.x2 = norm ? ComputerUseProtocol.normToPx(x2, sw) : x2;
            item.y2 = norm ? ComputerUseProtocol.normToPx(y2, sh) : y2;
            item.radius = args.optInt("radius", 48);
        }
        list.add(item);
        EvoxaOverlayHud.get().showAnnotations(ctx, a11y, list, snap != null ? snap.secureRects : null);
        return CapabilityResult.success("Annotation rendered.", CapabilityResult.data("hud", EvoxaOverlayHud.get().getSnapshotState()));
    }

    private static void highlightNodeBriefly(Context ctx, EvoxaUIHierarchyInspector.UiNodeSnapshot n,
                                             List<android.graphics.Rect> secure, String label) {
        if (n == null || !sShowHud) return;
        List<EvoxaOverlayHud.AnnotationItem> list = new ArrayList<>();
        EvoxaOverlayHud.AnnotationItem a = new EvoxaOverlayHud.AnnotationItem();
        a.shape = "box";
        a.x1 = n.left; a.y1 = n.top; a.x2 = n.right; a.y2 = n.bottom;
        a.label = label;
        a.expiresAtMs = System.currentTimeMillis() + 2600L;
        list.add(a);
        EvoxaOverlayHud.get().showAnnotations(ctx, EvoxaA11yService.isConnected(), list, secure);
    }

    private static void syncHud(Context ctx, String state, String detail) {
        if (!sShowHud) return;
        EvoxaOverlayHud.get().setCallbacks(new EvoxaOverlayHud.HudCallbacks() {
            @Override public void onEmergencyStop() { emergencyStop(ctx, "User pressed Emergency Stop on HUD"); }
            @Override public void onTogglePause(boolean paused) {
                EvoxaTaskOrchestrator.get().setPaused(paused);
            }
            @Override public void onSteerPromptRequested() { }
        });
        EvoxaOverlayHud.get().showOrUpdateHud(ctx, EvoxaA11yService.isConnected(),
                state, detail, EvoxaTaskOrchestrator.get().getState().paused);
    }

    private static CapabilityResult captureScreenFrame(Context ctx) {
        EvoxaScreenCaptureEngine eng = EvoxaScreenCaptureEngine.get();
        String b64 = eng.getLastFrameBase64();
        long ageMs = System.currentTimeMillis() - eng.getLastFrameAtMs();
        if ((b64 == null || b64.isEmpty() || ageMs > 1800L) && Build.VERSION.SDK_INT >= 30 && EvoxaA11yService.isConnected()) {
            EvoxaUIHierarchyInspector.ScreenSnapshot snap = EvoxaA11yService.inspectCurrentScreen();
            String a11yShot = EvoxaA11yService.captureMaskedBitmapBase64(snap != null ? snap.secureRects : null, 768);
            if (a11yShot != null && !a11yShot.isEmpty()) b64 = a11yShot;
        }
        if (b64 == null || b64.isEmpty()) {
            return CapabilityResult.failure("No fresh screen frame yet. Start Skydive Screen Stream or enable Accessibility Service (Android 11+).");
        }
        return CapabilityResult.success("Screen frame captured.",
                CapabilityResult.data("imageBase64", b64, "imageMime", "image/jpeg",
                        "framesCaptured", eng.getFramesCaptured(), "framesSkipped", eng.getFramesSkipped()));
    }

    public static JSONObject statusJson(Context ctx) {
        JSONObject o = new JSONObject();
        try {
            o.put("accessibilityConnected", EvoxaA11yService.isConnected());
            o.put("overlayReady", EvoxaOverlayHud.get().canShowOverlay(ctx, EvoxaA11yService.isConnected()));
            o.put("projectionActive", EvoxaScreenCaptureEngine.get().isProjectionActive());
            o.put("framesCaptured", EvoxaScreenCaptureEngine.get().getFramesCaptured());
            o.put("framesSkipped", EvoxaScreenCaptureEngine.get().getFramesSkipped());
            o.put("requireConfirmations", sRequireConfirmations);
            o.put("annotationsEnabled", sAnnotationsEnabled);
            o.put("showHud", sShowHud);
            o.put("session", EvoxaTaskOrchestrator.get().getState().toJson());
            o.put("hud", EvoxaOverlayHud.get().getSnapshotState());
            o.put("permissions", CapabilityPermissionsChecker.status(ctx).toJSONObject());
        } catch (Exception ignored) { }
        return o;
    }

    private static void sleepQuiet(long ms) {
        try { Thread.sleep(Math.max(50L, ms)); } catch (InterruptedException ignored) { }
    }
}
