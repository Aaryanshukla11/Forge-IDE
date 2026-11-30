#ifndef NAPI_VERSION
#define NAPI_VERSION 9
#endif

#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include <windows.h>
#include <node_api.h>

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <string>

namespace {

std::string FormatWin32Error(DWORD code) {
  LPWSTR buf = nullptr;
  DWORD len = FormatMessageW(
      FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
      nullptr,
      code,
      MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
      reinterpret_cast<LPWSTR>(&buf),
      0,
      nullptr);
  std::string result = "Win32 error " + std::to_string(code);
  if (len > 0 && buf != nullptr) {
    int utf8Len = WideCharToMultiByte(CP_UTF8, 0, buf, static_cast<int>(len), nullptr, 0, nullptr, nullptr);
    if (utf8Len > 0) {
      std::string msg(static_cast<size_t>(utf8Len), '\0');
      WideCharToMultiByte(CP_UTF8, 0, buf, static_cast<int>(len), msg.data(), utf8Len, nullptr, nullptr);
      while (!msg.empty() && (msg.back() == '\r' || msg.back() == '\n' || msg.back() == ' ')) {
        msg.pop_back();
      }
      if (!msg.empty()) {
        result += ": " + msg;
      }
    }
    LocalFree(buf);
  }
  return result;
}

int64_t FileTimeToUnixMs(const FILETIME& ft) {
  ULARGE_INTEGER uli;
  uli.LowPart = ft.dwLowDateTime;
  uli.HighPart = ft.dwHighDateTime;
  constexpr uint64_t EPOCH_DIFF_100NS = 116444736000000000ULL;
  if (uli.QuadPart < EPOCH_DIFF_100NS) {
    return 0;
  }
  return static_cast<int64_t>((uli.QuadPart - EPOCH_DIFF_100NS) / 10000ULL);
}

bool TryGetProcessStartTimeMs(HANDLE hProc, int64_t& startTimeMsOut) {
  FILETIME creation{};
  FILETIME exitTime{};
  FILETIME kernelTime{};
  FILETIME userTime{};
  if (!GetProcessTimes(hProc, &creation, &exitTime, &kernelTime, &userTime)) {
    return false;
  }
  startTimeMsOut = FileTimeToUnixMs(creation);
  return true;
}

bool IsHandleAlreadySignaledExited(HANDLE hProc) {
  // WAIT_OBJECT_0 indicates the process object has already signaled termination
  return WaitForSingleObject(hProc, 0) == WAIT_OBJECT_0;
}

bool StartTimesMatch(int64_t actualMs, int64_t expectedMs) {
  int64_t diff = actualMs >= expectedMs ? (actualMs - expectedMs) : (expectedMs - actualMs);
  return diff <= 1;
}

struct VerifiedHandleWrapper {
  HANDLE hProcess = nullptr;
  DWORD pid = 0;
  int64_t startTimeMs = 0;
  bool closed = false;

  void Close() {
    if (!closed && hProcess != nullptr && hProcess != INVALID_HANDLE_VALUE) {
      CloseHandle(hProcess);
      hProcess = nullptr;
      closed = true;
    }
  }

  ~VerifiedHandleWrapper() {
    Close();
  }
};

void FinalizeProcessHandle(napi_env /*env*/, void* data, void* /*hint*/) {
  delete static_cast<VerifiedHandleWrapper*>(data);
}

napi_value HandleTerminate(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  uint32_t waitTimeoutMs = 3000;
  if (argc >= 1) {
    napi_valuetype valType = napi_undefined;
    napi_typeof(env, args[0], &valType);
    if (valType == napi_number) {
      napi_get_value_uint32(env, args[0], &waitTimeoutMs);
    }
  }

  VerifiedHandleWrapper* wrap = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&wrap));

  napi_value resObj;
  napi_create_object(env, &resObj);

  auto setBool = [&](const char* name, bool val) {
    napi_value b;
    napi_get_boolean(env, val, &b);
    napi_set_named_property(env, resObj, name, b);
  };

  if (wrap == nullptr || wrap->closed || wrap->hProcess == nullptr) {
    setBool("killAttempted", false);
    setBool("exitedConfirmed", false);
    setBool("alreadyExited", false);
    return resObj;
  }

  // Check on the RETAINED kernel handle (never by PID) if original process already exited
  if (IsHandleAlreadySignaledExited(wrap->hProcess)) {
    setBool("killAttempted", false);
    setBool("exitedConfirmed", false);
    setBool("alreadyExited", true);
    return resObj;
  }

  // Re-verify process start time on the retained handle immediately prior to TerminateProcess
  int64_t currentStartMs = 0;
  if (!TryGetProcessStartTimeMs(wrap->hProcess, currentStartMs) ||
      !StartTimesMatch(currentStartMs, wrap->startTimeMs)) {
    setBool("killAttempted", false);
    setBool("exitedConfirmed", false);
    setBool("alreadyExited", false);
    return resObj;
  }

  BOOL termOk = TerminateProcess(wrap->hProcess, 1);
  if (!termOk) {
    // Check if the process raced cleanly into exited state just as TerminateProcess fired
    if (WaitForSingleObject(wrap->hProcess, 100) == WAIT_OBJECT_0) {
      setBool("killAttempted", true);
      setBool("exitedConfirmed", true);
      setBool("alreadyExited", false);
      return resObj;
    }
    setBool("killAttempted", false);
    setBool("exitedConfirmed", false);
    setBool("alreadyExited", false);
    return resObj;
  }

  DWORD waitRes = WaitForSingleObject(wrap->hProcess, waitTimeoutMs);
  bool exitedConfirmed = (waitRes == WAIT_OBJECT_0);
  setBool("killAttempted", true);
  setBool("exitedConfirmed", exitedConfirmed);
  setBool("alreadyExited", false);
  return resObj;
}

napi_value HandleClose(napi_env env, napi_callback_info info) {
  napi_value thisVal;
  napi_get_cb_info(env, info, nullptr, nullptr, &thisVal, nullptr);

  VerifiedHandleWrapper* wrap = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&wrap));
  if (wrap != nullptr) {
    wrap->Close();
  }

  napi_value undefined;
  napi_get_undefined(env, &undefined);
  return undefined;
}

napi_value QueryStartTimeMs(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  napi_value nullVal;
  napi_get_null(env, &nullVal);
  if (argc < 1) return nullVal;

  int64_t pidNum = 0;
  if (napi_get_value_int64(env, args[0], &pidNum) != napi_ok || pidNum <= 0) {
    return nullVal;
  }

  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, static_cast<DWORD>(pidNum));
  if (hProc == nullptr) {
    return nullVal;
  }

  if (IsHandleAlreadySignaledExited(hProc)) {
    CloseHandle(hProc);
    return nullVal;
  }

  int64_t startMs = 0;
  bool ok = TryGetProcessStartTimeMs(hProc, startMs);
  CloseHandle(hProc);

  if (!ok) {
    return nullVal;
  }

  napi_value numVal;
  napi_create_double(env, static_cast<double>(startMs), &numVal);
  return numVal;
}

napi_value ProbeProcess(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  int64_t pidNum = 0;
  if (argc < 1 || napi_get_value_int64(env, args[0], &pidNum) != napi_ok || pidNum <= 0) {
    napi_value obj;
    napi_create_object(env, &obj);
    napi_value fVal;
    napi_get_boolean(env, false, &fVal);
    napi_set_named_property(env, obj, "alive", fVal);
    napi_set_named_property(env, obj, "pidReused", fVal);
    napi_set_named_property(env, obj, "accessDenied", fVal);
    return obj;
  }

  bool hasExpected = false;
  int64_t expectedStartMs = 0;
  if (argc >= 2) {
    napi_valuetype t = napi_undefined;
    napi_typeof(env, args[1], &t);
    if (t == napi_number) {
      double d = 0;
      napi_get_value_double(env, args[1], &d);
      if (std::isfinite(d) && d > 0) {
        hasExpected = true;
        expectedStartMs = static_cast<int64_t>(d);
      }
    }
  }

  bool alive = false;
  bool pidReused = false;
  bool accessDenied = false;
  bool hasActualStart = false;
  int64_t actualStartMs = 0;

  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, static_cast<DWORD>(pidNum));
  if (hProc == nullptr) {
    DWORD err = GetLastError();
    if (err == ERROR_ACCESS_DENIED) {
      alive = true;
      accessDenied = true;
    } else {
      alive = false;
    }
  } else {
    if (IsHandleAlreadySignaledExited(hProc)) {
      alive = false;
    } else {
      alive = true;
      if (TryGetProcessStartTimeMs(hProc, actualStartMs)) {
        hasActualStart = true;
        if (hasExpected && !StartTimesMatch(actualStartMs, expectedStartMs)) {
          pidReused = true;
        }
      }
    }
    CloseHandle(hProc);
  }

  napi_value obj;
  napi_create_object(env, &obj);

  napi_value aliveVal, reusedVal, deniedVal, startVal;
  napi_get_boolean(env, alive, &aliveVal);
  napi_get_boolean(env, pidReused, &reusedVal);
  napi_get_boolean(env, accessDenied, &deniedVal);
  if (hasActualStart) {
    napi_create_double(env, static_cast<double>(actualStartMs), &startVal);
  } else {
    napi_get_null(env, &startVal);
  }

  napi_set_named_property(env, obj, "alive", aliveVal);
  napi_set_named_property(env, obj, "pidReused", reusedVal);
  napi_set_named_property(env, obj, "accessDenied", deniedVal);
  napi_set_named_property(env, obj, "actualStartTimeMs", startVal);
  return obj;
}

napi_value OpenVerifiedHandle(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  napi_value obj;
  napi_create_object(env, &obj);

  auto returnStatus = [&](const char* statusStr) {
    napi_value s;
    napi_create_string_utf8(env, statusStr, NAPI_AUTO_LENGTH, &s);
    napi_set_named_property(env, obj, "status", s);
    return obj;
  };

  int64_t pidNum = 0;
  double expectedD = 0;
  if (argc < 2 || napi_get_value_int64(env, args[0], &pidNum) != napi_ok || pidNum <= 0 ||
      napi_get_value_double(env, args[1], &expectedD) != napi_ok || !std::isfinite(expectedD) || expectedD <= 0) {
    napi_value reasonVal;
    napi_create_string_utf8(env, "Missing valid (pid, process_start_time_ms) identity", NAPI_AUTO_LENGTH, &reasonVal);
    napi_set_named_property(env, obj, "reason", reasonVal);
    return returnStatus("unconfirmed");
  }

  DWORD pid = static_cast<DWORD>(pidNum);
  int64_t expectedStartMs = static_cast<int64_t>(expectedD);

  HANDLE hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE, FALSE, pid);
  if (hProc == nullptr) {
    DWORD err = GetLastError();
    if (err == ERROR_ACCESS_DENIED) {
      // Attempt query-only handle to check if PID was reused before treating as unconfirmed
      HANDLE hQuery = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid);
      if (hQuery != nullptr) {
        if (IsHandleAlreadySignaledExited(hQuery)) {
          CloseHandle(hQuery);
          return returnStatus("absent");
        }
        int64_t actualStart = 0;
        if (TryGetProcessStartTimeMs(hQuery, actualStart) && !StartTimesMatch(actualStart, expectedStartMs)) {
          CloseHandle(hQuery);
          napi_value actualVal;
          napi_create_double(env, static_cast<double>(actualStart), &actualVal);
          napi_set_named_property(env, obj, "actualStartTimeMs", actualVal);
          return returnStatus("pid_reused");
        }
        CloseHandle(hQuery);
      }

      napi_value reasonVal;
      std::string msg = "OpenProcess denied terminate access: " + FormatWin32Error(err);
      napi_create_string_utf8(env, msg.c_str(), NAPI_AUTO_LENGTH, &reasonVal);
      napi_set_named_property(env, obj, "reason", reasonVal);
      return returnStatus("unconfirmed");
    }

    return returnStatus("absent");
  }

  if (IsHandleAlreadySignaledExited(hProc)) {
    CloseHandle(hProc);
    return returnStatus("absent");
  }

  int64_t actualStartMs = 0;
  if (!TryGetProcessStartTimeMs(hProc, actualStartMs)) {
    DWORD err = GetLastError();
    CloseHandle(hProc);
    napi_value reasonVal;
    std::string msg = "GetProcessTimes failed: " + FormatWin32Error(err);
    napi_create_string_utf8(env, msg.c_str(), NAPI_AUTO_LENGTH, &reasonVal);
    napi_set_named_property(env, obj, "reason", reasonVal);
    return returnStatus("unconfirmed");
  }

  if (!StartTimesMatch(actualStartMs, expectedStartMs)) {
    CloseHandle(hProc);
    napi_value actualVal;
    napi_create_double(env, static_cast<double>(actualStartMs), &actualVal);
    napi_set_named_property(env, obj, "actualStartTimeMs", actualVal);
    return returnStatus("pid_reused");
  }

  // Identity verified! Retain kernel handle bound specifically to this EPROCESS
  auto* wrap = new VerifiedHandleWrapper{hProc, pid, actualStartMs, false};
  napi_value handleObj;
  napi_create_object(env, &handleObj);
  napi_wrap(env, handleObj, wrap, FinalizeProcessHandle, nullptr, nullptr);

  napi_value pidVal, startVal, fnTerminate, fnClose;
  napi_create_double(env, static_cast<double>(pid), &pidVal);
  napi_create_double(env, static_cast<double>(actualStartMs), &startVal);
  napi_create_function(env, "terminate", NAPI_AUTO_LENGTH, HandleTerminate, nullptr, &fnTerminate);
  napi_create_function(env, "close", NAPI_AUTO_LENGTH, HandleClose, nullptr, &fnClose);

  napi_set_named_property(env, handleObj, "pid", pidVal);
  napi_set_named_property(env, handleObj, "startTimeMs", startVal);
  napi_set_named_property(env, handleObj, "terminate", fnTerminate);
  napi_set_named_property(env, handleObj, "close", fnClose);

  napi_set_named_property(env, obj, "handle", handleObj);
  return returnStatus("verified");
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_value fnQueryStart, fnProbe, fnOpenVerified;
  napi_create_function(env, "queryStartTimeMs", NAPI_AUTO_LENGTH, QueryStartTimeMs, nullptr, &fnQueryStart);
  napi_create_function(env, "probeProcess", NAPI_AUTO_LENGTH, ProbeProcess, nullptr, &fnProbe);
  napi_create_function(env, "openVerifiedHandle", NAPI_AUTO_LENGTH, OpenVerifiedHandle, nullptr, &fnOpenVerified);

  napi_set_named_property(env, exports, "queryStartTimeMs", fnQueryStart);
  napi_set_named_property(env, exports, "probeProcess", fnProbe);
  napi_set_named_property(env, exports, "openVerifiedHandle", fnOpenVerified);
  return exports;
}
