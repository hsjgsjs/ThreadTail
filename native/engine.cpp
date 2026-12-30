// Cross-platform CPU semantic worker (Linux, macOS, Windows) for ThreadTail.
// All resources are read relative to the installed executable.
// {"id":3,"embed":["..."]} returns q16 vectors in order, bypassing the legacy cache.
// Keeps a bounded in-memory LRU cache of recent note vectors for the process lifetime only.
// {"id":1,"q":"...","docs":["..."]} is answered with {"id":1,"scores":[...],"cached":n}, and
// {"id":2,"forget":["..."]} drops these texts and is answered with {"id":2,"forgot":n,"cached":n}.
// No session identifiers, persistent index, core dumps, network access, or text logs.
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#include <malloc.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#include <malloc/malloc.h>
#else
#include <malloc.h>
#endif
#endif

#include <algorithm>
#include <array>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <list>
#include <new>
#include <stdexcept>
#include <string>
#include <thread>
#include <unordered_map>
#include <utility>
#include <vector>
#include "json.hpp"
#include "onnxruntime_cxx_api.h"
#include "boundaries.h"
#include "model-revision.h"

namespace fs = std::filesystem;
using Json = nlohmann::json;
using Ids = std::vector<int64_t>;
using Vector = std::array<float, 512>;

static constexpr size_t MAX_LINE_BYTES = 262144;
static constexpr size_t MAX_TEXT_BYTES = 2048;
static constexpr size_t MAX_DOCS = 100;
static constexpr size_t MAX_CACHE_ENTRIES = 256;

static void wipe(void* p, size_t n) {
    // Called through a volatile pointer, or the compiler would drop a write that nobody reads.
    static void* (*const volatile fill)(void*, int, size_t) = std::memset;
    fill(p, 0, n);
}

// One normalized CLS at a time. Quantization in the model can depend on
// neighbouring samples if we batch tensors, so batch only the IPC.
struct Encoded {
    Vector v;
    std::array<unsigned char, 1024> bytes;
    ~Encoded() { wipe(this, sizeof(*this)); }

    std::string base64() {
        static constexpr char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for (size_t i = 0; i < v.size(); ++i) {
            const auto q = static_cast<uint16_t>(std::lrint(std::clamp(v[i], -1.f, 1.f) * 32767.f));
            bytes[2 * i] = static_cast<unsigned char>(q);
            bytes[2 * i + 1] = static_cast<unsigned char>(q >> 8);
        }
        std::string out;
        out.reserve(1368);
        unsigned bits = 0, count = 0;
        for (unsigned b : bytes) {
            bits = (bits << 8) | b;
            count += 8;
            while (count >= 6) {
                count -= 6;
                out += alphabet[(bits >> count) & 63];
            }
        }
        if (count) out += alphabet[(bits << (6 - count)) & 63];
        while (out.size() % 4) out += '=';
        return out;
    }
};

// Memory is cleared as it is freed. A dropped text is then gone together with every copy that parsing,
// tokenizing and caching made of it, and does not linger until something else happens to reuse the place.
void* operator new(size_t n) {
    if (void* p = std::malloc(n ? n : 1)) return p;
    throw std::bad_alloc();
}
void operator delete(void* p) noexcept {
    if (!p) return;
#if defined(_WIN32)
    wipe(p, _msize(p));
#elif defined(__APPLE__)
    wipe(p, malloc_size(p));
#else
    wipe(p, malloc_usable_size(p));
#endif
    std::free(p);
}
void operator delete(void* p, size_t) noexcept { operator delete(p); }

// Reads requests line by line. The buffer of a standard stream would keep the last of them.
class Lines {
    std::string rest;
public:
    bool next(std::string& line) {
        std::array<char, 16384> part;
        size_t from = 0;
        for (;;) {
            const auto end = rest.find('\n', from);
            if (end != std::string::npos) {
                std::string(rest, 0, end).swap(line);
                std::string(rest, end + 1).swap(rest);
                return true;
            }
            from = rest.size();
#ifdef _WIN32
            const auto got = _read(0, part.data(), static_cast<unsigned>(part.size()));
#else
            const auto got = read(0, part.data(), part.size());
            if (got < 0 && errno == EINTR) continue;
#endif
            if (got <= 0) {
                std::string().swap(line);
                line.swap(rest);
                return !line.empty();
            }
            rest.append(part.data(), static_cast<size_t>(got));
            wipe(part.data(), part.size());
        }
    }
};

static std::u32string decode_utf8(const std::string& bytes) {
    std::u32string out;
    out.reserve(bytes.size());
    const size_t n = bytes.size();
    for (size_t i = 0; i < n;) {
        const uint8_t b0 = static_cast<uint8_t>(bytes[i]);
        if (b0 < 0x80) {
            out.push_back(static_cast<char32_t>(b0));
            ++i;
        } else if ((b0 & 0xE0) == 0xC0 && i + 1 < n) {
            const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
            if ((b1 & 0xC0) != 0x80) { out.push_back(0xFFFD); ++i; continue; }
            const char32_t cp = ((char32_t(b0 & 0x1F) << 6) | char32_t(b1 & 0x3F));
            out.push_back(cp >= 0x80 ? cp : 0xFFFD);
            i += 2;
        } else if ((b0 & 0xF0) == 0xE0 && i + 2 < n) {
            const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
            const uint8_t b2 = static_cast<uint8_t>(bytes[i + 2]);
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80) { out.push_back(0xFFFD); ++i; continue; }
            const char32_t cp = (char32_t(b0 & 0x0F) << 12) | (char32_t(b1 & 0x3F) << 6) | char32_t(b2 & 0x3F);
            out.push_back((cp >= 0x800 && !(cp >= 0xD800 && cp <= 0xDFFF)) ? cp : 0xFFFD);
            i += 3;
        } else if ((b0 & 0xF8) == 0xF0 && i + 3 < n) {
            const uint8_t b1 = static_cast<uint8_t>(bytes[i + 1]);
            const uint8_t b2 = static_cast<uint8_t>(bytes[i + 2]);
            const uint8_t b3 = static_cast<uint8_t>(bytes[i + 3]);
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80) {
                out.push_back(0xFFFD);
                ++i;
                continue;
            }
            const char32_t cp = (char32_t(b0 & 0x07) << 18) | (char32_t(b1 & 0x3F) << 12) |
                                (char32_t(b2 & 0x3F) << 6) | char32_t(b3 & 0x3F);
            out.push_back((cp >= 0x10000 && cp <= 0x10FFFF) ? cp : 0xFFFD);
            i += 4;
        } else {
            out.push_back(0xFFFD);
            ++i;
        }
    }
    return out;
}

static fs::path executable_dir() {
#ifdef _WIN32
    std::wstring buf(32768, L'\0');
    DWORD len = GetModuleFileNameW(nullptr, buf.data(), static_cast<DWORD>(buf.size()));
    if (len == 0 || len >= buf.size()) throw std::runtime_error("exe");
    buf.resize(len);
    return fs::weakly_canonical(fs::path(buf)).parent_path();
#elif defined(__APPLE__)
    uint32_t size = 0;
    _NSGetExecutablePath(nullptr, &size);
    if (size == 0) throw std::runtime_error("exe");
    std::string buf(size, '\0');
    if (_NSGetExecutablePath(buf.data(), &size) != 0) throw std::runtime_error("exe");
    return fs::canonical(fs::path(buf.c_str())).parent_path();
#else
    return fs::canonical("/proc/self/exe").parent_path();
#endif
}

// On macOS app bundles, non-code resources live in Contents/Resources so codesign seals them
// in CodeResources rather than extended attributes (which tar archives do not preserve).
static fs::path resource_dir() {
    const auto dir = executable_dir();
#ifdef __APPLE__
    const auto res = dir.parent_path() / "Resources";
    if (fs::exists(res / "vocab.txt")) return res;
#endif
    return dir;
}

class Tokenizer {
    std::unordered_map<std::u32string, int64_t> vocab;
    const std::array<std::u32string, 5> special{U"[PAD]", U"[UNK]", U"[CLS]", U"[SEP]", U"[MASK]"};

    // Greedy WordPiece. A failed suffix replaces the entire word with one unknown.
    void append(Ids& ids, const std::u32string& word) const {
        if (word.empty()) return;
        if (word.size() > 100) { ids.push_back(100); return; }
        const size_t start = ids.size();
        for (size_t p = 0; p < word.size();) {
            size_t end = word.size();
            for (; end > p; --end) {
                auto item = vocab.find((p ? U"##" : U"") + word.substr(p, end - p));
                if (item != vocab.end()) { ids.push_back(item->second); break; }
            }
            if (p == end) { ids.resize(start); ids.push_back(100); break; }
            p = end;
        }
    }

public:
    explicit Tokenizer(const fs::path& file) {
        std::ifstream input(file, std::ios::binary);
        std::string line;
        int64_t id = 0;
        while (std::getline(input, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            vocab.emplace(decode_utf8(line), id++);
        }
        if (id != 21128 || vocab.at(U"[CLS]") != 101) throw std::runtime_error("vocabulary");
    }

    Ids encode(const std::string& text) const {
        Ids ids{101};
        std::u32string word;
        auto flush = [&] { append(ids, word); word.clear(); };
        const auto chars = decode_utf8(text);
        for (size_t i = 0; i < chars.size() && ids.size() < 255;) {
            if (chars[i] == U'[') {
                auto it = std::find_if(special.begin(), special.end(), [&](const auto& token) {
                    return chars.compare(i, token.size(), token) == 0;
                });
                if (it != special.end()) {
                    flush();
                    ids.push_back(vocab.at(*it));
                    i += it->size();
                    continue;
                }
            }
            auto ch = chars[i++];
            switch (boundary(ch)) {
                case Drop: break;
                case Space: flush(); break;
                case Single: flush(); word += ch; flush(); break;
                case Join: word += ch; break;
            }
        }
        flush();
        if (ids.size() > 255) ids.resize(255);
        ids.push_back(102);
        return ids;
    }
};

// Read-only memory-mapped weights kept alive for the lifetime of the ORT session.
class Weights {
#ifdef _WIN32
    HANDLE file_handle = INVALID_HANDLE_VALUE;
    HANDLE map_handle = nullptr;
#endif
public:
    void* data = nullptr;
    size_t length = 0;

    explicit Weights(const fs::path& path) {
#ifdef _WIN32
        file_handle = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr,
                                  OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file_handle == INVALID_HANDLE_VALUE) throw std::runtime_error("open");
        LARGE_INTEGER sz{};
        if (!GetFileSizeEx(file_handle, &sz) || sz.QuadPart <= 0) {
            CloseHandle(file_handle);
            file_handle = INVALID_HANDLE_VALUE;
            throw std::runtime_error("size");
        }
        length = static_cast<size_t>(sz.QuadPart);
        map_handle = CreateFileMappingW(file_handle, nullptr, PAGE_READONLY, 0, 0, nullptr);
        if (!map_handle) {
            CloseHandle(file_handle);
            file_handle = INVALID_HANDLE_VALUE;
            throw std::runtime_error("map");
        }
        data = MapViewOfFile(map_handle, FILE_MAP_READ, 0, 0, 0);
        if (!data) {
            CloseHandle(map_handle);
            CloseHandle(file_handle);
            map_handle = nullptr;
            file_handle = INVALID_HANDLE_VALUE;
            throw std::runtime_error("view");
        }
#else
        int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC);
        if (fd < 0) throw std::runtime_error("open");
        struct stat st{};
        if (fstat(fd, &st) || st.st_size <= 0) {
            close(fd);
            throw std::runtime_error("size");
        }
        length = static_cast<size_t>(st.st_size);
        data = mmap(nullptr, length, PROT_READ, MAP_PRIVATE, fd, 0);
        close(fd);
        if (data == MAP_FAILED) {
            data = nullptr;
            throw std::runtime_error("map");
        }
#endif
    }

    Weights(const Weights&) = delete;
    Weights& operator=(const Weights&) = delete;

    ~Weights() {
#ifdef _WIN32
        if (data) UnmapViewOfFile(data);
        if (map_handle) CloseHandle(map_handle);
        if (file_handle != INVALID_HANDLE_VALUE) CloseHandle(file_handle);
#else
        if (data) munmap(data, length);
#endif
    }
};

// Working memory for the runtime, aligned for its kernels. It goes back through operator delete as well, so
// what a note turned into on its way to a vector is cleared with it.
struct Clearing : OrtAllocator {
    Ort::MemoryInfo info = Ort::MemoryInfo::CreateCpu(OrtDeviceAllocator, OrtMemTypeDefault);
    Clearing() : OrtAllocator{} {
        static constexpr size_t ALIGN = 64;
        version = ORT_API_VERSION;
        Alloc = [](OrtAllocator*, size_t n) -> void* {
            void* raw = operator new(n + ALIGN + sizeof(void*));
            const auto at = reinterpret_cast<uintptr_t>(raw) + sizeof(void*) + ALIGN - 1;
            void* p = reinterpret_cast<void*>(at - at % ALIGN);
            static_cast<void**>(p)[-1] = raw;
            return p;
        };
        Free = [](OrtAllocator*, void* p) {
            if (p) operator delete(static_cast<void**>(p)[-1]);
        };
        Info = [](const OrtAllocator* self) -> const OrtMemoryInfo* {
            return static_cast<const Clearing*>(self)->info;
        };
    }
};

class Model {
    Weights weights;
    Clearing clearing;
    Ort::Env env{ORT_LOGGING_LEVEL_FATAL, "threadtail"};
    Ort::MemoryInfo memory = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    Ort::Session session{nullptr};
public:
    explicit Model(const fs::path& path, int threads) : weights(path) {
        Ort::SessionOptions opt;
        opt.SetIntraOpNumThreads(threads).SetInterOpNumThreads(1);
        opt.DisableCpuMemArena().DisableMemPattern();
        opt.AddConfigEntry("session.disable_prepacking", "1");
        Ort::ThrowOnError(Ort::GetApi().RegisterAllocator(env, &clearing));
        opt.AddConfigEntry("session.use_env_allocators", "1");
        opt.AddConfigEntry("session.load_model_format", "ORT");
        opt.AddConfigEntry("session.use_ort_model_bytes_directly", "1");
        opt.AddConfigEntry("session.use_ort_model_bytes_for_initializers", "1");
        session = Ort::Session(env, weights.data, weights.length, opt);
    }

    // Written in place, so that no copy of a note's vector is left on the stack.
    void embed(Ids ids, Vector& v) {
        Ids mask(ids.size(), 1), types(ids.size(), 0);
        const int64_t dims[] = {1, static_cast<int64_t>(ids.size())};
        auto tensor = [&](Ids& x) {
            return Ort::Value::CreateTensor<int64_t>(memory, x.data(), x.size(), dims, 2);
        };
        Ort::Value inputs[] = {tensor(ids), tensor(mask), tensor(types)};
        const char* names[] = {"input_ids", "attention_mask", "token_type_ids"};
        const char* outputs[] = {"last_hidden_state"};
        auto result = session.Run(Ort::RunOptions{nullptr}, names, inputs, 3, outputs, 1);
        const auto info = result.at(0).GetTensorTypeAndShapeInfo();
        if (info.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT ||
            info.GetShape() != Ids{1, dims[1], static_cast<int64_t>(v.size())})
            throw std::runtime_error("shape");
        auto cls = result[0].GetTensorData<float>();
        double norm = 0;
        for (size_t j = 0; j < v.size(); ++j) norm += double(cls[j]) * cls[j];
        if (!(norm > 0) || !std::isfinite(norm)) throw std::runtime_error("norm");
        norm = std::sqrt(norm);
        for (size_t j = 0; j < v.size(); ++j) v[j] = static_cast<float>(cls[j] / norm);
    }

    // Its kernels keep small buffers of their own between runs. The longest possible input, which says
    // nothing, takes the place of whatever the last one left there.
    void overwrite() {
        Vector none;
        embed(Ids(256, 103), none);
    }
};

// Bounded in-memory LRU cache of note vectors (exact UTF-8 key, zero disk persistence).
class VectorCache {
    using Entry = std::pair<std::string, Vector>;
    std::list<Entry> lru;
    std::unordered_map<std::string, std::list<Entry>::iterator> index;
public:
    const Vector& get_or_compute(const std::string& text, const Tokenizer& tok, Model& model) {
        auto it = index.find(text);
        if (it != index.end()) {
            lru.splice(lru.begin(), lru, it->second);
            return it->second->second;
        }
        if (lru.size() >= MAX_CACHE_ENTRIES) {
            index.erase(lru.back().first);
            lru.pop_back();
        }
        lru.emplace_front(text, Vector());
        model.embed(tok.encode(text), lru.front().second);
        index[lru.front().first] = lru.begin();
        return lru.front().second;
    }
    bool forget(const std::string& text) {
        const auto it = index.find(text);
        if (it == index.end()) return false;
        lru.erase(it->second);
        index.erase(it);
        return true;
    }
    size_t size() const { return lru.size(); }
};

static double dot(const Vector& a, const Vector& b) {
    double sum = 0;
    for (size_t j = 0; j < a.size(); ++j) sum += double(a[j]) * double(b[j]);
    return sum;
}

static bool valid_text(const Json& s) {
    if (!s.is_string()) return false;
    const auto& str = s.get_ref<const std::string&>();
    return !str.empty() && str.size() <= MAX_TEXT_BYTES;
}

int main(int argc, char** argv) try {
#ifdef _WIN32
    SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#else
    struct rlimit rl{0, 0};
    setrlimit(RLIMIT_CORE, &rl);
#endif

    const auto base = resource_dir();
    Tokenizer tokenizer(base / "vocab.txt");
    std::string line;
    if (argc == 2 && std::string(argv[1]) == "--tokens") {
        while (std::getline(std::cin, line)) {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            std::cout << Json(tokenizer.encode(Json::parse(line).get<std::string>())) << '\n' << std::flush;
        }
        return 0;
    }

    int hw = static_cast<int>(std::thread::hardware_concurrency());
    int threads = std::clamp(hw > 0 ? hw : 1, 1, 2);
    if (argc == 3 && std::string(argv[1]) == "--threads") {
        threads = std::clamp(std::stoi(argv[2]), 1, 4);
    }

    Model model(base / "embedding.ort", threads);
    VectorCache cache;
    Vector query;
    model.embed(tokenizer.encode("\xE9\xA2\x84\xE7\x83\xAD"), query);
    std::cout << Json{{"ready", true}, {"embed", true}, {"dim", 512}, {"fmt", "q16"},
                      {"modelRevision", MODEL_REVISION}} << '\n' << std::flush;

    Lines input;
    while (input.next(line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        if (line.size() > MAX_LINE_BYTES) return 2;
        auto request = Json::parse(line, nullptr, false);
        std::string().swap(line);
        const bool known = request.is_object() && request.contains("id") && request["id"].is_number_unsigned();
        if (request.contains("embed")) {
            const auto& texts = request["embed"];
            if (!known || request.size() != 2 || !texts.is_array() || texts.empty() ||
                texts.size() > MAX_DOCS + 1 || !std::all_of(texts.begin(), texts.end(), valid_text)) {
                std::cout << "null\n" << std::flush;
                continue;
            }
            Json vecs = Json::array();
            for (const auto& text : texts) {
                Encoded result;
                model.embed(tokenizer.encode(text.get_ref<const std::string&>()), result.v);
                vecs.push_back(result.base64());
            }
            const Json reply{{"id", request["id"]}, {"vecs", std::move(vecs)}};
            request = nullptr;
            std::cout << reply << '\n' << std::flush;
            continue;
        }
        if (known && request.contains("forget") && request["forget"].is_array() &&
            request["forget"].size() <= MAX_CACHE_ENTRIES &&
            std::all_of(request["forget"].begin(), request["forget"].end(), valid_text)) {
            size_t forgot = 0;
            for (const auto& text : request["forget"]) forgot += cache.forget(text.get_ref<const std::string&>());
            const Json reply{{"id", request["id"]}, {"forgot", forgot}, {"cached", cache.size()}};
            // The request holds the texts as well. It goes before the answer says that they are gone.
            request = nullptr;
            if (forgot) model.overwrite();
            std::cout << reply << '\n' << std::flush;
            continue;
        }
        if (!known ||
            !request.contains("q") || !valid_text(request["q"]) ||
            !request.contains("docs") || !request["docs"].is_array() ||
            request["docs"].empty() || request["docs"].size() > MAX_DOCS ||
            !std::all_of(request["docs"].begin(), request["docs"].end(), valid_text)) {
            std::cout << "null\n" << std::flush;
            continue;
        }
        model.embed(tokenizer.encode(request["q"].get_ref<const std::string&>()), query);
        std::vector<double> scores;
        scores.reserve(request["docs"].size());
        for (const auto& doc : request["docs"]) {
            const Vector& dv = cache.get_or_compute(doc.get_ref<const std::string&>(), tokenizer, model);
            const double s = dot(query, dv);
            scores.push_back(std::round(s * 100000.0) / 100000.0);
        }
        std::cout << Json{{"id", request["id"]}, {"scores", scores}, {"cached", cache.size()}} << '\n' << std::flush;
    }
    return 0;
} catch (...) {
    // Host logs capture stderr. Do not print exception messages, paths or inputs.
    std::cerr << "ThreadTail local model unavailable\n" << std::flush;
    return 1;
}
