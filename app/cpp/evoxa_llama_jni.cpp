#include <jni.h>
#include <android/log.h>
#include <atomic>
#include <chrono>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "llama.h"
#include "ggml-backend.h"

#define TAG "EvoxaLlama"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)

namespace {

struct EvoxaCtx {
    llama_model * model = nullptr;
    llama_context * ctx = nullptr;
    const llama_vocab * vocab = nullptr;
    std::string model_path;
    std::string arch;
    std::string chat_template;
    int32_t n_ctx = 2048;
    int32_t n_threads = 4;
};

std::once_flag g_backend_once;
std::atomic<bool> g_cancel_req{false};
std::mutex g_gen_mutex;

static bool abort_callback(void * /*user_data*/) {
    return g_cancel_req.load(std::memory_order_relaxed);
}

static size_t valid_utf8_prefix(const std::string & s) {
    size_t n = s.size();
    size_t i = 0;
    while (i < n) {
        unsigned char c = static_cast<unsigned char>(s[i]);
        size_t len = 1;
        if ((c & 0x80) == 0) len = 1;
        else if ((c & 0xE0) == 0xC0) len = 2;
        else if ((c & 0xF0) == 0xE0) len = 3;
        else if ((c & 0xF8) == 0xF0) len = 4;
        else { i++; continue; }
        if (i + len > n) break;
        i += len;
    }
    return i;
}

static std::string jstr(JNIEnv * env, jstring js) {
    if (!js) return "";
    const char * p = env->GetStringUTFChars(js, nullptr);
    if (!p) return "";
    std::string out(p);
    env->ReleaseStringUTFChars(js, p);
    return out;
}

} // namespace

extern "C" JNIEXPORT void JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeInitBackend(JNIEnv * env, jclass /*cls*/, jstring jLibDir) {
    std::string libDir = jstr(env, jLibDir);
    std::call_once(g_backend_once, [&]() {
        ggml_backend_load_all_from_path(libDir.empty() ? nullptr : libDir.c_str());
        llama_backend_init();
        LOGI("llama_backend_init ready (libDir=%s)", libDir.c_str());
    });
}

extern "C" JNIEXPORT jboolean JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeProbeModel(JNIEnv * env, jclass /*cls*/, jstring jPath) {
    std::string path = jstr(env, jPath);
    if (path.empty()) return JNI_FALSE;
    llama_model_params mparams = llama_model_default_params();
    mparams.vocab_only = true;
    llama_model * m = llama_model_load_from_file(path.c_str(), mparams);
    if (!m) {
        LOGE("nativeProbeModel failed: %s", path.c_str());
        return JNI_FALSE;
    }
    const llama_vocab * v = llama_model_get_vocab(m);
    bool ok = v != nullptr && llama_vocab_n_tokens(v) > 0;
    llama_model_free(m);
    return ok ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jlong JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeLoadModel(
        JNIEnv * env, jclass /*cls*/, jstring jPath, jint nCtx, jint nThreads) {
    std::string path = jstr(env, jPath);
    if (path.empty()) return 0;

    llama_model_params mparams = llama_model_default_params();
    mparams.n_gpu_layers = 0;

    llama_model * model = llama_model_load_from_file(path.c_str(), mparams);
    if (!model) {
        LOGE("Failed to load GGUF model: %s", path.c_str());
        return 0;
    }

    int32_t safeCtx = nCtx >= 512 ? nCtx : 2048;
    int32_t safeThreads = nThreads >= 1 ? (nThreads <= 8 ? nThreads : 8) : 4;

    llama_context_params cparams = llama_context_default_params();
    cparams.n_ctx = static_cast<uint32_t>(safeCtx);
    cparams.n_batch = 256;
    cparams.n_ubatch = 256;
    cparams.n_threads = safeThreads;
    cparams.n_threads_batch = safeThreads;
    cparams.abort_callback = abort_callback;
    cparams.abort_callback_data = nullptr;

    llama_context * ctx = llama_init_from_model(model, cparams);
    if (!ctx) {
        LOGE("Failed to create llama_context for %s (n_ctx=%d)", path.c_str(), safeCtx);
        llama_model_free(model);
        return 0;
    }

    auto * holder = new EvoxaCtx();
    holder->model = model;
    holder->ctx = ctx;
    holder->vocab = llama_model_get_vocab(model);
    holder->model_path = path;
    holder->n_ctx = safeCtx;
    holder->n_threads = safeThreads;

    char buf[128] = {0};
    if (llama_model_meta_val_str(model, "general.architecture", buf, sizeof(buf)) > 0) {
        holder->arch = buf;
    }
    const char * tmpl = llama_model_chat_template(model, nullptr);
    if (tmpl) holder->chat_template = tmpl;

    LOGI("Loaded model arch=%s n_ctx=%d threads=%d vocab=%d",
         holder->arch.c_str(), holder->n_ctx, holder->n_threads,
         holder->vocab ? llama_vocab_n_tokens(holder->vocab) : 0);
    return reinterpret_cast<jlong>(holder);
}

extern "C" JNIEXPORT void JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeUnloadModel(JNIEnv * /*env*/, jclass /*cls*/, jlong handle) {
    if (handle == 0) return;
    g_cancel_req.store(true, std::memory_order_relaxed);
    std::lock_guard<std::mutex> lock(g_gen_mutex);
    auto * holder = reinterpret_cast<EvoxaCtx *>(handle);
    if (holder->ctx) llama_free(holder->ctx);
    if (holder->model) llama_model_free(holder->model);
    delete holder;
    LOGI("Unloaded native model cleanly");
}

extern "C" JNIEXPORT void JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeCancel(JNIEnv * /*env*/, jclass /*cls*/) {
    g_cancel_req.store(true, std::memory_order_relaxed);
}

extern "C" JNIEXPORT jstring JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeFormatChat(
        JNIEnv * env, jclass /*cls*/, jlong handle, jobjectArray jRoles, jobjectArray jContents, jstring jHint) {
    std::string hint = jstr(env, jHint);
    const char * tmpl = nullptr;
    if (handle != 0) {
        auto * h = reinterpret_cast<EvoxaCtx *>(handle);
        if (!h->chat_template.empty()) tmpl = h->chat_template.c_str();
    }
    jsize count = jRoles ? env->GetArrayLength(jRoles) : 0;
    std::vector<std::string> roleStrs;
    std::vector<std::string> contentStrs;
    roleStrs.reserve(count);
    contentStrs.reserve(count);
    for (jsize i = 0; i < count; i++) {
        auto r = static_cast<jstring>(env->GetObjectArrayElement(jRoles, i));
        auto c = static_cast<jstring>(env->GetObjectArrayElement(jContents, i));
        roleStrs.push_back(jstr(env, r));
        contentStrs.push_back(jstr(env, c));
        if (r) env->DeleteLocalRef(r);
        if (c) env->DeleteLocalRef(c);
    }
    std::vector<llama_chat_message> msgs;
    msgs.reserve(count);
    for (jsize i = 0; i < count; i++) {
        msgs.push_back({ roleStrs[i].c_str(), contentStrs[i].c_str() });
    }

    size_t estLen = 512;
    for (const auto & s : contentStrs) estLen += s.size() + 32;
    std::vector<char> buf(estLen * 2);

    int32_t res = llama_chat_apply_template(
            tmpl, msgs.data(), msgs.size(), true, buf.data(), static_cast<int32_t>(buf.size()));
    if (res > static_cast<int32_t>(buf.size())) {
        buf.resize(static_cast<size_t>(res) + 64);
        res = llama_chat_apply_template(
                tmpl, msgs.data(), msgs.size(), true, buf.data(), static_cast<int32_t>(buf.size()));
    }
    if (res > 0 && res < static_cast<int32_t>(buf.size())) {
        return env->NewStringUTF(std::string(buf.data(), static_cast<size_t>(res)).c_str());
    }

    // Fallback ChatML / Gemma formatting when model template isn't built-in
    std::string fallback;
    if (hint == "gemma") {
        for (jsize i = 0; i < count; i++) {
            std::string role = roleStrs[i] == "assistant" ? "model" : "user";
            fallback += "<start_of_turn>" + role + "\n" + contentStrs[i] + "<end_of_turn>\n";
        }
        fallback += "<start_of_turn>model\n";
    } else {
        for (jsize i = 0; i < count; i++) {
            fallback += "<|im_start|>" + roleStrs[i] + "\n" + contentStrs[i] + "<|im_end|>\n";
        }
        fallback += "<|im_start|>assistant\n";
    }
    return env->NewStringUTF(fallback.c_str());
}

extern "C" JNIEXPORT jint JNICALL
Java_ai_evoxa_app_LlamaCppEngine_nativeGenerate(
        JNIEnv * env, jclass /*cls*/, jlong handle, jstring jPrompt, jint maxTokens, jfloat temp, jobject jCallback) {
    if (handle == 0 || !jCallback) return -1;

    std::lock_guard<std::mutex> lock(g_gen_mutex);
    g_cancel_req.store(false, std::memory_order_relaxed);

    auto * holder = reinterpret_cast<EvoxaCtx *>(handle);
    if (!holder->model || !holder->ctx || !holder->vocab) return -1;

    jclass cbCls = env->GetObjectClass(jCallback);
    jmethodID onTokenMid = env->GetMethodID(cbCls, "onNativeToken", "(Ljava/lang/String;)V");
    jmethodID onStatsMid = env->GetMethodID(cbCls, "onNativeStats", "(IJD)V");
    if (!onTokenMid || !onStatsMid) {
        env->DeleteLocalRef(cbCls);
        return -2;
    }

    std::string prompt = jstr(env, jPrompt);
    llama_memory_clear(llama_get_memory(holder->ctx), true);

    const int n_prompt_est = -llama_tokenize(holder->vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), nullptr, 0, true, true);
    int n_tokens = n_prompt_est > 0 ? n_prompt_est : static_cast<int>(prompt.size()) + 16;
    std::vector<llama_token> tokens(static_cast<size_t>(n_tokens));
    n_tokens = llama_tokenize(holder->vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), tokens.data(), static_cast<int32_t>(tokens.size()), true, true);
    if (n_tokens < 0) {
        tokens.resize(static_cast<size_t>(-n_tokens) + 8);
        n_tokens = llama_tokenize(holder->vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()), tokens.data(), static_cast<int32_t>(tokens.size()), true, true);
    }
    if (n_tokens <= 0) {
        env->DeleteLocalRef(cbCls);
        return -3;
    }
    tokens.resize(static_cast<size_t>(n_tokens));

    const int32_t n_ctx = static_cast<int32_t>(llama_n_ctx(holder->ctx));
    const int32_t reserve_gen = 64;
    if (n_tokens > n_ctx - reserve_gen) {
        // Keep the latest tokens inside safe KV window to avoid OOM/overflow on low-RAM phones
        int32_t keep = std::max(64, n_ctx - std::min(static_cast<int32_t>(maxTokens), n_ctx / 2));
        if (keep < n_tokens) {
            std::vector<llama_token> trimmed;
            trimmed.push_back(tokens.front());
            trimmed.insert(trimmed.end(), tokens.end() - (keep - 1), tokens.end());
            tokens.swap(trimmed);
            n_tokens = static_cast<int32_t>(tokens.size());
        }
    }

    auto t_start = std::chrono::steady_clock::now();

    // Prompt prefill in 256-token chunks so abort checks remain responsive
    const int32_t n_batch = 256;
    for (int32_t pos = 0; pos < n_tokens; pos += n_batch) {
        if (g_cancel_req.load(std::memory_order_relaxed)) {
            env->DeleteLocalRef(cbCls);
            return 1; // cancelled
        }
        int32_t chunk = std::min(n_batch, n_tokens - pos);
        llama_batch batch = llama_batch_get_one(tokens.data() + pos, chunk);
        int32_t dec = llama_decode(holder->ctx, batch);
        if (dec != 0) {
            env->DeleteLocalRef(cbCls);
            return g_cancel_req.load(std::memory_order_relaxed) ? 1 : -4;
        }
    }

    auto sparams = llama_sampler_chain_default_params();
    llama_sampler * smpl = llama_sampler_chain_init(sparams);
    if (temp <= 0.05f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(smpl, llama_sampler_init_top_k(40));
        llama_sampler_chain_add(smpl, llama_sampler_init_top_p(0.92f, 1));
        llama_sampler_chain_add(smpl, llama_sampler_init_min_p(0.05f, 1));
        llama_sampler_chain_add(smpl, llama_sampler_init_temp(temp));
        llama_sampler_chain_add(smpl, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    }

    int32_t maxGen = std::min(static_cast<int32_t>(maxTokens), std::max(32, n_ctx - n_tokens - 4));
    int32_t generated = 0;
    long firstTokenMs = -1;
    std::string pendingUtf8;
    std::chrono::steady_clock::time_point t_first_gen;

    for (int32_t step = 0; step < maxGen; step++) {
        if (g_cancel_req.load(std::memory_order_relaxed)) {
            llama_sampler_free(smpl);
            env->DeleteLocalRef(cbCls);
            return 1;
        }
        llama_token new_tok = llama_sampler_sample(smpl, holder->ctx, -1);
        if (llama_vocab_is_eog(holder->vocab, new_tok)) break;

        char piece[256];
        int32_t plen = llama_token_to_piece(holder->vocab, new_tok, piece, sizeof(piece), 0, false);
        if (plen > 0) {
            pendingUtf8.append(piece, static_cast<size_t>(plen));
            size_t emitLen = valid_utf8_prefix(pendingUtf8);
            if (emitLen > 0) {
                std::string chunk = pendingUtf8.substr(0, emitLen);
                pendingUtf8.erase(0, emitLen);
                if (firstTokenMs < 0) {
                    t_first_gen = std::chrono::steady_clock::now();
                    firstTokenMs = std::chrono::duration_cast<std::chrono::milliseconds>(t_first_gen - t_start).count();
                }
                jstring jTok = env->NewStringUTF(chunk.c_str());
                env->CallVoidMethod(jCallback, onTokenMid, jTok);
                env->DeleteLocalRef(jTok);
            }
        }
        generated++;

        llama_batch nextBatch = llama_batch_get_one(&new_tok, 1);
        int32_t dec = llama_decode(holder->ctx, nextBatch);
        if (dec != 0) {
            break;
        }
    }

    if (!pendingUtf8.empty()) {
        size_t emitLen = valid_utf8_prefix(pendingUtf8);
        if (emitLen > 0) {
            jstring jTok = env->NewStringUTF(pendingUtf8.substr(0, emitLen).c_str());
            env->CallVoidMethod(jCallback, onTokenMid, jTok);
            env->DeleteLocalRef(jTok);
        }
    }

    auto t_end = std::chrono::steady_clock::now();
    if (firstTokenMs < 0) {
        firstTokenMs = std::chrono::duration_cast<std::chrono::milliseconds>(t_end - t_start).count();
    }
    double genSec = generated > 1
        ? std::chrono::duration<double>(t_end - t_first_gen).count()
        : std::chrono::duration<double>(t_end - t_start).count();
    double tps = (genSec > 0.01) ? (static_cast<double>(generated) / genSec) : 0.0;

    env->CallVoidMethod(jCallback, onStatsMid, generated, static_cast<jlong>(firstTokenMs), tps);

    llama_sampler_free(smpl);
    env->DeleteLocalRef(cbCls);
    return g_cancel_req.load(std::memory_order_relaxed) ? 1 : 0;
}
