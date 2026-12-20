/*
 * EVOXA 10.1 — Persistent Autonomous Computer Use Task Orchestrator
 * Tracks full multi-screen TaskSession state machines, sticky app locks, retry/backoff budgets,
 * checkpoints, user-wait suspension/resumption, and Emergency Stop cancellation.
 */
package ai.evoxa.app.computeruse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;

public final class EvoxaTaskOrchestrator {

    public enum TaskState {
        IDLE,
        LAUNCH_APP,
        VERIFY_FOREGROUND,
        OBSERVE_INITIAL_SCREEN,
        HANDLE_PREVIEW_OR_LOADING,
        DETECT_PROFILE_SELECTION,
        WAIT_FOR_USER,
        RESUME_AFTER_PROFILE_SELECTION,
        LOCATE_SEARCH,
        OPEN_SEARCH,
        VERIFY_INPUT_FOCUS,
        ENTER_QUERY,
        VERIFY_QUERY,
        SUBMIT_SEARCH,
        WAIT_FOR_RESULTS,
        INSPECT_RESULTS,
        VERIFY_FINAL_STATE,
        REPORT_RESULT,
        FAILED,
        BLOCKED,
        CANCELLED
    }

    public static final class SessionState {
        public String taskId = "task_" + UUID.randomUUID().toString().substring(0, 8);
        public String sessionId = "cu_" + UUID.randomUUID().toString().substring(0, 8);
        public String originalInstruction = "";
        public String normalizedIntent = "";
        public String activeGoal = "";
        public String lockedPackage = "";
        public String lockedAppName = "";
        public long lockedAtMs = 0L;
        public TaskState taskState = TaskState.IDLE;
        public String status = "Idle";
        public boolean paused = false;
        public boolean stopRequested = false;
        public String cancellationToken = "tok_" + UUID.randomUUID().toString().substring(0, 8);
        public int stepCount = 0;
        public int retryCount = 0;
        public int maxRetries = 4;
        public long startedAtMs = System.currentTimeMillis();
        public long lastActivityMs = System.currentTimeMillis();
        public long maxDurationMs = 60000L;
        public String latestForegroundPkg = "";
        public String latestScreenHash = "";
        public String lastVerifiedScreenState = "";
        public String currentTargetElement = "";
        public String waitingForUserReason = "";
        public String lastCheckpoint = "";
        public String failureReason = "";
        public final List<String> completedActions = new ArrayList<>();
        public final List<String> pendingActions = new ArrayList<>();
        public final Set<String> approvedBindingTokens = new HashSet<>();
        public final List<JSONObject> actionHistory = new ArrayList<>();

        public boolean isExpired() {
            return maxDurationMs > 0L && (System.currentTimeMillis() - startedAtMs) > maxDurationMs;
        }

        public void transition(TaskState next, String checkpointNote) {
            this.taskState = next != null ? next : TaskState.IDLE;
            this.status = next != null ? next.name() : "IDLE";
            this.lastActivityMs = System.currentTimeMillis();
            if (checkpointNote != null && !checkpointNote.isEmpty()) {
                this.lastCheckpoint = next.name() + ": " + checkpointNote;
            }
        }

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("taskId", taskId);
                o.put("sessionId", sessionId);
                o.put("originalInstruction", originalInstruction);
                o.put("normalizedIntent", normalizedIntent);
                o.put("activeGoal", activeGoal);
                o.put("lockedPackage", lockedPackage);
                o.put("lockedAppName", lockedAppName);
                o.put("targetPackage", lockedPackage);
                o.put("lockedAtMs", lockedAtMs);
                o.put("taskState", taskState.name());
                o.put("status", status);
                o.put("paused", paused);
                o.put("stopRequested", stopRequested);
                o.put("cancellationToken", cancellationToken);
                o.put("stepCount", stepCount);
                o.put("retryCount", retryCount);
                o.put("maxRetries", maxRetries);
                o.put("startedAtMs", startedAtMs);
                o.put("lastActivityMs", lastActivityMs);
                o.put("maxDurationMs", maxDurationMs);
                o.put("latestForegroundPkg", latestForegroundPkg);
                o.put("latestScreenHash", latestScreenHash);
                o.put("lastVerifiedScreenState", lastVerifiedScreenState);
                o.put("currentTargetElement", currentTargetElement);
                o.put("waitingForUserReason", waitingForUserReason);
                o.put("lastCheckpoint", lastCheckpoint);
                o.put("failureReason", failureReason);
                JSONArray comp = new JSONArray();
                for (int i = 0; i < completedActions.size(); i++) comp.put(completedActions.get(i));
                o.put("completedActions", comp);
                JSONArray pend = new JSONArray();
                for (int i = 0; i < pendingActions.size(); i++) pend.put(pendingActions.get(i));
                o.put("pendingActions", pend);
                JSONArray hist = new JSONArray();
                int start = Math.max(0, actionHistory.size() - 25);
                for (int i = start; i < actionHistory.size(); i++) hist.put(actionHistory.get(i));
                o.put("actionHistory", hist);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private static final EvoxaTaskOrchestrator INSTANCE = new EvoxaTaskOrchestrator();

    public static EvoxaTaskOrchestrator get() {
        return INSTANCE;
    }

    private final SessionState state = new SessionState();
    private EvoxaUIHierarchyInspector.ScreenSnapshot latestSnapshot = null;

    private EvoxaTaskOrchestrator() { }

    public synchronized SessionState getState() {
        return state;
    }

    public synchronized void beginTask(String instruction, String normalizedIntent,
                                      String pkg, String appName, List<String> planSteps) {
        state.taskId = "task_" + UUID.randomUUID().toString().substring(0, 8);
        state.originalInstruction = instruction == null ? "" : instruction;
        state.normalizedIntent = normalizedIntent == null ? "" : normalizedIntent;
        state.activeGoal = state.originalInstruction;
        state.startedAtMs = System.currentTimeMillis();
        state.lastActivityMs = state.startedAtMs;
        state.retryCount = 0;
        state.stopRequested = false;
        state.paused = false;
        state.waitingForUserReason = "";
        state.failureReason = "";
        state.completedActions.clear();
        state.pendingActions.clear();
        if (planSteps != null) state.pendingActions.addAll(planSteps);
        if (pkg != null && !pkg.isEmpty()) state.lockedPackage = pkg;
        if (appName != null && !appName.isEmpty()) state.lockedAppName = appName;
        state.lockedAtMs = System.currentTimeMillis();
        state.transition(TaskState.LAUNCH_APP, "Initialized task for " + state.lockedPackage);
    }

    public synchronized void updateLatestSnapshot(EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        this.latestSnapshot = snap;
        state.lastActivityMs = System.currentTimeMillis();
        if (snap != null) {
            if (snap.foregroundPackage != null && !snap.foregroundPackage.isEmpty()
                    && !"ai.evoxa.app".equals(snap.foregroundPackage)) {
                state.latestForegroundPkg = snap.foregroundPackage;
            }
            if (snap.screenHash != null) {
                state.latestScreenHash = snap.screenHash;
                state.lastVerifiedScreenState = snap.foregroundPackage + "#" + snap.screenHash;
            }
        }
    }

    public synchronized EvoxaUIHierarchyInspector.ScreenSnapshot getLatestSnapshot() {
        return latestSnapshot;
    }

    public synchronized void lockToApp(String pkg, String appName, String goal) {
        state.stopRequested = false;
        state.paused = false;
        if (pkg != null && !pkg.trim().isEmpty()) state.lockedPackage = pkg.trim();
        if (appName != null && !appName.trim().isEmpty()) state.lockedAppName = appName.trim();
        if (goal != null && !goal.trim().isEmpty()) {
            state.activeGoal = goal.trim();
            if (state.originalInstruction.isEmpty()) state.originalInstruction = state.activeGoal;
        }
        state.lockedAtMs = System.currentTimeMillis();
        state.lastActivityMs = state.lockedAtMs;
        if (state.taskState == TaskState.IDLE) {
            state.transition(TaskState.OBSERVE_INITIAL_SCREEN, "Locked to " + state.lockedPackage);
        }
    }

    public synchronized void clearTaskLock() {
        state.lockedPackage = "";
        state.lockedAppName = "";
        state.activeGoal = "";
        state.lockedAtMs = 0L;
        state.waitingForUserReason = "";
        state.transition(TaskState.IDLE, "Task context cleared");
    }

    public synchronized void setStatus(String status) {
        if (status != null) {
            state.status = status;
            state.lastActivityMs = System.currentTimeMillis();
        }
    }

    public synchronized void transition(TaskState next, String checkpoint) {
        state.transition(next, checkpoint);
    }

    public synchronized void markStepCompleted(String stepLabel) {
        if (stepLabel != null && !stepLabel.isEmpty()) {
            state.completedActions.add(stepLabel);
            state.pendingActions.remove(stepLabel);
            state.lastActivityMs = System.currentTimeMillis();
        }
    }

    public synchronized void setPaused(boolean paused) {
        state.paused = paused;
        state.status = paused ? "Paused" : state.taskState.name();
        state.lastActivityMs = System.currentTimeMillis();
    }

    public synchronized void requestEmergencyStop(String reason) {
        state.stopRequested = true;
        state.paused = false;
        state.transition(TaskState.CANCELLED, reason);
        if (reason != null && !reason.isEmpty()) state.failureReason = reason;
    }

    public synchronized void resetStopFlag() {
        state.stopRequested = false;
    }

    public synchronized void approveBindingToken(String token) {
        if (token != null && !token.trim().isEmpty()) {
            state.approvedBindingTokens.add(token.trim());
        }
    }

    public synchronized String approvedTokenOrEmpty(String expectedToken) {
        return (expectedToken != null && state.approvedBindingTokens.contains(expectedToken))
                ? expectedToken
                : "";
    }

    public synchronized void recordAction(ComputerUseProtocol.ActionCommand cmd,
                                          EvoxaActionVerifier.VerificationOutcome outcome) {
        state.stepCount++;
        state.lastActivityMs = System.currentTimeMillis();
        try {
            JSONObject entry = cmd != null ? cmd.toJson() : new JSONObject();
            if (outcome != null) entry.put("verification", outcome.toJson());
            entry.put("ts", System.currentTimeMillis());
            state.actionHistory.add(entry);
            if (outcome != null && outcome.verified) {
                state.completedActions.add((cmd != null ? cmd.command : "action") + ": " + outcome.evidence);
            }
            if (state.actionHistory.size() > 60) {
                state.actionHistory.remove(0);
            }
        } catch (Exception ignored) { }
    }

    public synchronized boolean shouldRouteSearchInLockedApp(String userCommand, String liveForegroundPkg) {
        String low = userCommand == null ? "" : userCommand.trim().toLowerCase(Locale.ROOT);
        if (low.isEmpty()) return false;
        if (low.contains("on google") || low.contains("on the web") || low.contains("in chrome")
                || low.contains("search web") || low.contains("search the web")
                || low.contains("look up online") || low.contains("ai overview")) {
            return false;
        }
        String effectivePkg = !state.lockedPackage.isEmpty()
                ? state.lockedPackage
                : (liveForegroundPkg != null ? liveForegroundPkg : state.latestForegroundPkg);
        if (effectivePkg.isEmpty() || "ai.evoxa.app".equals(effectivePkg)
                || "com.android.launcher".equals(effectivePkg)
                || "com.google.android.apps.nexuslauncher".equals(effectivePkg)) {
            return false;
        }
        return low.contains("search") || low.contains("find") || low.contains("tap")
                || low.contains("type") || low.contains("enter") || low.contains("open ")
                || low.contains("scroll") || low.contains("select") || low.contains("click");
    }

    public synchronized String effectiveTargetPackage(String liveForegroundPkg) {
        if (!state.lockedPackage.isEmpty()) return state.lockedPackage;
        if (liveForegroundPkg != null && !liveForegroundPkg.isEmpty() && !"ai.evoxa.app".equals(liveForegroundPkg)) {
            return liveForegroundPkg;
        }
        return state.latestForegroundPkg;
    }
}
