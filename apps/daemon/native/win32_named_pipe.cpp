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
#include <aclapi.h>
#include <sddl.h>
#include <node_api.h>

#include <atomic>
#include <cstdint>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

namespace {

constexpr ULONG_PTR KEY_PIPE_IO = 1;
constexpr ULONG_PTR KEY_COMMAND = 2;
constexpr DWORD PIPE_BUFFER_BYTES = 65536;
constexpr size_t READ_CHUNK_BYTES = 65536;
constexpr size_t MAX_NATIVE_WRITE_QUEUE_BYTES = 32 * 1024 * 1024;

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

std::wstring Utf8ToWide(const std::string& input) {
  if (input.empty()) return {};
  int wlen = MultiByteToWideChar(CP_UTF8, 0, input.c_str(), static_cast<int>(input.size()), nullptr, 0);
  if (wlen <= 0) return {};
  std::wstring out(static_cast<size_t>(wlen), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, input.c_str(), static_cast<int>(input.size()), out.data(), wlen);
  return out;
}

std::string WideToUtf8(const wchar_t* wstr) {
  if (wstr == nullptr || *wstr == L'\0') return {};
  int len = WideCharToMultiByte(CP_UTF8, 0, wstr, -1, nullptr, 0, nullptr, nullptr);
  if (len <= 1) return {};
  std::string out(static_cast<size_t>(len - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, -1, out.data(), len, nullptr, nullptr);
  return out;
}

struct OwnedSecurity {
  std::vector<uint8_t> userSidBuf;
  std::vector<uint8_t> aclBuf;
  SECURITY_DESCRIPTOR sd{};
  SECURITY_ATTRIBUTES sa{};

  PSID UserSid() {
    return userSidBuf.empty() ? nullptr : reinterpret_cast<PSID>(userSidBuf.data());
  }

  PACL Dacl() {
    return aclBuf.empty() ? nullptr : reinterpret_cast<PACL>(aclBuf.data());
  }
};

bool BuildCurrentUserSecurity(OwnedSecurity& out, std::string& errOut) {
  HANDLE hToken = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &hToken)) {
    errOut = "OpenProcessToken failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  DWORD needed = 0;
  GetTokenInformation(hToken, TokenUser, nullptr, 0, &needed);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || needed == 0) {
    DWORD code = GetLastError();
    CloseHandle(hToken);
    errOut = "GetTokenInformation(size) failed: " + FormatWin32Error(code);
    return false;
  }

  std::vector<uint8_t> tokenBuf(needed);
  if (!GetTokenInformation(hToken, TokenUser, tokenBuf.data(), needed, &needed)) {
    DWORD code = GetLastError();
    CloseHandle(hToken);
    errOut = "GetTokenInformation(TokenUser) failed: " + FormatWin32Error(code);
    return false;
  }
  CloseHandle(hToken);

  PTOKEN_USER pUser = reinterpret_cast<PTOKEN_USER>(tokenBuf.data());
  if (!IsValidSid(pUser->User.Sid)) {
    errOut = "Current process TokenUser SID is invalid";
    return false;
  }

  DWORD sidLen = GetLengthSid(pUser->User.Sid);
  out.userSidBuf.resize(sidLen);
  if (!CopySid(sidLen, out.UserSid(), pUser->User.Sid)) {
    errOut = "CopySid failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  DWORD aclSize = static_cast<DWORD>(sizeof(ACL) + sizeof(ACCESS_ALLOWED_ACE) - sizeof(DWORD)) + sidLen;
  // Align ACL size to DWORD boundary
  aclSize = (aclSize + sizeof(DWORD) - 1) & ~(sizeof(DWORD) - 1);
  out.aclBuf.resize(aclSize);

  if (!InitializeAcl(out.Dacl(), aclSize, ACL_REVISION)) {
    errOut = "InitializeAcl failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  // Grant GENERIC_READ | GENERIC_WRITE | SYNCHRONIZE exclusively to current User SID
  if (!AddAccessAllowedAce(out.Dacl(), ACL_REVISION, GENERIC_READ | GENERIC_WRITE | SYNCHRONIZE, out.UserSid())) {
    errOut = "AddAccessAllowedAce failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  if (!InitializeSecurityDescriptor(&out.sd, SECURITY_DESCRIPTOR_REVISION)) {
    errOut = "InitializeSecurityDescriptor failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  if (!SetSecurityDescriptorOwner(&out.sd, out.UserSid(), FALSE)) {
    errOut = "SetSecurityDescriptorOwner failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  if (!SetSecurityDescriptorDacl(&out.sd, TRUE, out.Dacl(), FALSE)) {
    errOut = "SetSecurityDescriptorDacl failed: " + FormatWin32Error(GetLastError());
    return false;
  }

  SetSecurityDescriptorControl(&out.sd, SE_DACL_PROTECTED, SE_DACL_PROTECTED);

  out.sa.nLength = sizeof(SECURITY_ATTRIBUTES);
  out.sa.lpSecurityDescriptor = &out.sd;
  out.sa.bInheritHandle = FALSE;
  return true;
}

struct AceInfo {
  std::string sid;
  DWORD accessMask;
  uint8_t aceType;
};

struct KernelSecuritySnapshot {
  DWORD pipeFlags = 0;
  bool rejectRemoteClients = false;
  bool firstInstanceFlagUsed = false;
  std::string ownerSid;
  std::string currentUserSid;
  std::string sddl;
  std::vector<AceInfo> daclAces;
};

bool CaptureKernelSecurity(HANDLE hPipe, bool firstInstanceFlagUsed, const std::string& currentUserSid, KernelSecuritySnapshot& out, std::string& errOut) {
  out.firstInstanceFlagUsed = firstInstanceFlagUsed;
  out.currentUserSid = currentUserSid;

  DWORD pipeFlags = 0;
  if (!GetNamedPipeInfo(hPipe, &pipeFlags, nullptr, nullptr, nullptr)) {
    errOut = "GetNamedPipeInfo failed: " + FormatWin32Error(GetLastError());
    return false;
  }
  out.pipeFlags = pipeFlags;
  out.rejectRemoteClients = (pipeFlags & PIPE_REJECT_REMOTE_CLIENTS) != 0;

  PSID pOwner = nullptr;
  PACL pDacl = nullptr;
  PSECURITY_DESCRIPTOR pSd = nullptr;
  DWORD secErr = GetSecurityInfo(
      hPipe,
      SE_KERNEL_OBJECT,
      OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &pOwner,
      nullptr,
      &pDacl,
      nullptr,
      &pSd);
  if (secErr != ERROR_SUCCESS) {
    errOut = "GetSecurityInfo failed: " + FormatWin32Error(secErr);
    return false;
  }

  if (pOwner != nullptr) {
    LPWSTR ownerStr = nullptr;
    if (ConvertSidToStringSidW(pOwner, &ownerStr)) {
      out.ownerSid = WideToUtf8(ownerStr);
      LocalFree(ownerStr);
    }
  }

  LPWSTR sddlStr = nullptr;
  if (ConvertSecurityDescriptorToStringSecurityDescriptorW(
          pSd, SDDL_REVISION_1, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &sddlStr, nullptr)) {
    out.sddl = WideToUtf8(sddlStr);
    LocalFree(sddlStr);
  }

  if (pDacl != nullptr) {
    for (WORD i = 0; i < pDacl->AceCount; ++i) {
      LPVOID pAce = nullptr;
      if (!GetAce(pDacl, i, &pAce) || pAce == nullptr) continue;
      ACE_HEADER* hdr = static_cast<ACE_HEADER*>(pAce);
      if (hdr->AceType == ACCESS_ALLOWED_ACE_TYPE) {
        ACCESS_ALLOWED_ACE* allowedAce = static_cast<ACCESS_ALLOWED_ACE*>(pAce);
        LPWSTR sidStr = nullptr;
        std::string sidUtf8;
        if (ConvertSidToStringSidW(reinterpret_cast<PSID>(&allowedAce->SidStart), &sidStr)) {
          sidUtf8 = WideToUtf8(sidStr);
          LocalFree(sidStr);
        }
        out.daclAces.push_back(AceInfo{sidUtf8, allowedAce->Mask, hdr->AceType});
      } else {
        out.daclAces.push_back(AceInfo{"unknown", 0, hdr->AceType});
      }
    }
  }

  LocalFree(pSd);
  return true;
}

enum class IoOpKind { Accept, Read, Write };

struct IoOverlapped : OVERLAPPED {
  IoOpKind kind;
  uint64_t connId = 0;
  uint64_t writeSeq = 0;
  std::vector<uint8_t> buf;

  IoOverlapped(IoOpKind k, uint64_t cid, size_t bufSize = 0)
      : OVERLAPPED{}, kind(k), connId(cid), buf(bufSize) {}
};

enum class CmdKind { Write, DestroyConn, PauseRead, ResumeRead, Stop };

struct PendingWriteChunk {
  std::vector<uint8_t> data;
  uint64_t writeSeq;
};

struct WorkerCommand {
  CmdKind kind;
  uint64_t connId = 0;
  uint64_t writeSeq = 0;
  std::vector<uint8_t> data;
};

struct JsEvent {
  enum class Type { Connection, Data, Close, WriteAck, ServerError };
  Type type;
  uint64_t connId = 0;
  uint64_t writeSeq = 0;
  bool ok = true;
  std::vector<uint8_t> payload;
  std::string message;
};

struct ConnTelemetry {
  std::atomic<size_t> nativeQueuedBytes{0};
  std::atomic<size_t> osInFlightBytes{0};
};

struct ConnState {
  uint64_t id;
  HANDLE hPipe = INVALID_HANDLE_VALUE;
  bool closed = false;
  bool closeEmitted = false;
  bool readInFlight = false;
  bool readPaused = false;
  bool writeInFlight = false;
  size_t nativeQueuedBytes = 0;
  size_t osInFlightBytes = 0;
  std::shared_ptr<ConnTelemetry> telemetry = std::make_shared<ConnTelemetry>();
  std::deque<PendingWriteChunk> writeQueue;
};

class Win32PipeServerContext {
 public:
  std::wstring pipeNameW;
  OwnedSecurity security;
  KernelSecuritySnapshot initialSecuritySnapshot;

  HANDLE hIocp = INVALID_HANDLE_VALUE;
  HANDLE listenPipe = INVALID_HANDLE_VALUE;
  bool stopping = false;
  size_t pendingIo = 0;
  uint64_t nextConnId = 1;
  std::unordered_map<uint64_t, std::unique_ptr<ConnState>> conns;

  std::mutex telemetryMutex;
  std::unordered_map<uint64_t, std::shared_ptr<ConnTelemetry>> connTelemetry;

  std::mutex cmdMutex;
  bool acceptingCommands = false;
  bool stopRequested = false;

  std::thread worker;
  napi_threadsafe_function tsfn = nullptr;

  ~Win32PipeServerContext() {
    ShutdownSync();
  }

  bool Start(const std::string& pipePath, napi_threadsafe_function cbTsfn, std::string& errOut) {
    if (pipePath.rfind("\\\\.\\pipe\\", 0) != 0 || pipePath.size() <= 9) {
      errOut = "Windows Named Pipe path must begin with \\\\.\\pipe\\";
      return false;
    }

    pipeNameW = Utf8ToWide(pipePath);
    if (pipeNameW.empty()) {
      errOut = "Invalid UTF-8 pipePath";
      return false;
    }

    if (!BuildCurrentUserSecurity(security, errOut)) {
      return false;
    }

    LPWSTR currentSidW = nullptr;
    std::string currentUserSid;
    if (ConvertSidToStringSidW(security.UserSid(), &currentSidW)) {
      currentUserSid = WideToUtf8(currentSidW);
      LocalFree(currentSidW);
    }

    // Create first instance atomically with FILE_FLAG_FIRST_PIPE_INSTANCE and PIPE_REJECT_REMOTE_CLIENTS
    HANDLE hFirst = CreatePipeInstance(true, errOut);
    if (hFirst == INVALID_HANDLE_VALUE) {
      return false;
    }

    if (!CaptureKernelSecurity(hFirst, true, currentUserSid, initialSecuritySnapshot, errOut)) {
      CloseHandle(hFirst);
      return false;
    }

    hIocp = CreateIoCompletionPort(INVALID_HANDLE_VALUE, nullptr, 0, 1);
    if (hIocp == nullptr) {
      errOut = "CreateIoCompletionPort failed: " + FormatWin32Error(GetLastError());
      CloseHandle(hFirst);
      hIocp = INVALID_HANDLE_VALUE;
      return false;
    }

    if (CreateIoCompletionPort(hFirst, hIocp, KEY_PIPE_IO, 0) == nullptr) {
      errOut = "Failed attaching pipe to IOCP: " + FormatWin32Error(GetLastError());
      CloseHandle(hFirst);
      CloseHandle(hIocp);
      hIocp = INVALID_HANDLE_VALUE;
      return false;
    }

    listenPipe = hFirst;
    tsfn = cbTsfn;

    if (!StartAccept(errOut)) {
      CloseHandle(listenPipe);
      listenPipe = INVALID_HANDLE_VALUE;
      CloseHandle(hIocp);
      hIocp = INVALID_HANDLE_VALUE;
      return false;
    }

    {
      std::lock_guard<std::mutex> lock(cmdMutex);
      acceptingCommands = true;
    }

    worker = std::thread([this]() { WorkerLoop(); });
    return true;
  }

  bool PostCommand(std::unique_ptr<WorkerCommand> cmd) {
    std::lock_guard<std::mutex> lock(cmdMutex);
    if (!acceptingCommands || hIocp == INVALID_HANDLE_VALUE) {
      return false;
    }
    if (cmd->kind == CmdKind::Stop) {
      acceptingCommands = false;
      stopRequested = true;
    }
    WorkerCommand* raw = cmd.release();
    if (!PostQueuedCompletionStatus(hIocp, 0, KEY_COMMAND, reinterpret_cast<LPOVERLAPPED>(raw))) {
      delete raw;
      return false;
    }
    return true;
  }

  void GetWriteTelemetry(uint64_t connId, size_t& nativeQueuedOut, size_t& osInFlightOut) {
    std::shared_ptr<ConnTelemetry> snap;
    {
      std::lock_guard<std::mutex> lock(telemetryMutex);
      auto it = connTelemetry.find(connId);
      if (it != connTelemetry.end()) {
        snap = it->second;
      }
    }
    if (snap) {
      nativeQueuedOut = snap->nativeQueuedBytes.load(std::memory_order_relaxed);
      osInFlightOut = snap->osInFlightBytes.load(std::memory_order_relaxed);
    } else {
      nativeQueuedOut = 0;
      osInFlightOut = 0;
    }
  }

  void JoinWorkerAndCleanup() {
    if (worker.joinable()) {
      worker.join();
    }
    if (hIocp != INVALID_HANDLE_VALUE) {
      CloseHandle(hIocp);
      hIocp = INVALID_HANDLE_VALUE;
    }
  }

  void ShutdownSync() {
    auto stopCmd = std::make_unique<WorkerCommand>();
    stopCmd->kind = CmdKind::Stop;
    PostCommand(std::move(stopCmd));
    JoinWorkerAndCleanup();
    if (tsfn != nullptr) {
      napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
      tsfn = nullptr;
    }
  }

 private:
  HANDLE CreatePipeInstance(bool firstInstance, std::string& errOut) {
    DWORD openMode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED;
    if (firstInstance) {
      openMode |= FILE_FLAG_FIRST_PIPE_INSTANCE;
    }
    DWORD pipeMode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;

    HANDLE hPipe = CreateNamedPipeW(
        pipeNameW.c_str(),
        openMode,
        pipeMode,
        PIPE_UNLIMITED_INSTANCES,
        PIPE_BUFFER_BYTES,
        PIPE_BUFFER_BYTES,
        0,
        &security.sa);

    if (hPipe == INVALID_HANDLE_VALUE) {
      errOut = "CreateNamedPipeW failed: " + FormatWin32Error(GetLastError());
    }
    return hPipe;
  }

  void EmitEvent(std::unique_ptr<JsEvent> ev) {
    if (tsfn == nullptr) return;
    JsEvent* raw = ev.release();
    napi_status st = napi_call_threadsafe_function(tsfn, raw, napi_tsfn_nonblocking);
    if (st != napi_ok) {
      delete raw;
    }
  }

  bool StartAccept(std::string& errOut) {
    if (listenPipe == INVALID_HANDLE_VALUE || stopping) {
      return false;
    }
    auto ov = std::make_unique<IoOverlapped>(IoOpKind::Accept, 0, 0);
    BOOL ok = ConnectNamedPipe(listenPipe, ov.get());
    if (ok) {
      // Completed immediately (unusual on overlapped pipe, treat like ERROR_PIPE_CONNECTED)
      pendingIo++;
      IoOverlapped* raw = ov.release();
      if (!PostQueuedCompletionStatus(hIocp, 0, KEY_PIPE_IO, raw)) {
        pendingIo--;
        delete raw;
        errOut = "PostQueuedCompletionStatus(Accept) failed";
        return false;
      }
      return true;
    }

    DWORD err = GetLastError();
    if (err == ERROR_IO_PENDING) {
      pendingIo++;
      ov.release();
      return true;
    }
    if (err == ERROR_PIPE_CONNECTED) {
      pendingIo++;
      IoOverlapped* raw = ov.release();
      if (!PostQueuedCompletionStatus(hIocp, 0, KEY_PIPE_IO, raw)) {
        pendingIo--;
        delete raw;
        errOut = "PostQueuedCompletionStatus(ERROR_PIPE_CONNECTED) failed";
        return false;
      }
      return true;
    }

    errOut = "ConnectNamedPipe failed: " + FormatWin32Error(err);
    return false;
  }

  void SyncTelemetry(ConnState& conn) {
    if (conn.telemetry) {
      conn.telemetry->nativeQueuedBytes.store(conn.nativeQueuedBytes, std::memory_order_relaxed);
      conn.telemetry->osInFlightBytes.store(conn.osInFlightBytes, std::memory_order_relaxed);
    }
  }

  void StartRead(ConnState& conn) {
    if (stopping || conn.closed || conn.readPaused || conn.readInFlight || conn.hPipe == INVALID_HANDLE_VALUE) return;
    auto ov = std::make_unique<IoOverlapped>(IoOpKind::Read, conn.id, READ_CHUNK_BYTES);
    conn.readInFlight = true;
    pendingIo++;

    DWORD dummy = 0;
    BOOL ok = ReadFile(
        conn.hPipe,
        ov->buf.data(),
        static_cast<DWORD>(ov->buf.size()),
        &dummy,
        ov.get());
    if (!ok) {
      DWORD err = GetLastError();
      if (err != ERROR_IO_PENDING) {
        pendingIo--;
        conn.readInFlight = false;
        CloseConnection(conn);
        return;
      }
    }
    ov.release();
  }

  void StartNextWrite(ConnState& conn) {
    if (stopping || conn.closed || conn.hPipe == INVALID_HANDLE_VALUE || conn.writeInFlight) {
      return;
    }
    if (conn.writeQueue.empty()) return;

    PendingWriteChunk chunk = std::move(conn.writeQueue.front());
    conn.writeQueue.pop_front();
    const size_t chunkBytes = chunk.data.size();
    if (conn.nativeQueuedBytes >= chunkBytes) {
      conn.nativeQueuedBytes -= chunkBytes;
    } else {
      conn.nativeQueuedBytes = 0;
    }

    if (chunk.data.empty()) {
      SyncTelemetry(conn);
      auto ack = std::make_unique<JsEvent>();
      ack->type = JsEvent::Type::WriteAck;
      ack->connId = conn.id;
      ack->writeSeq = chunk.writeSeq;
      ack->ok = true;
      EmitEvent(std::move(ack));
      StartNextWrite(conn);
      return;
    }

    auto ov = std::make_unique<IoOverlapped>(IoOpKind::Write, conn.id, 0);
    ov->writeSeq = chunk.writeSeq;
    ov->buf = std::move(chunk.data);

    conn.writeInFlight = true;
    conn.osInFlightBytes = ov->buf.size();
    SyncTelemetry(conn);
    pendingIo++;

    DWORD dummy = 0;
    BOOL ok = WriteFile(
        conn.hPipe,
        ov->buf.data(),
        static_cast<DWORD>(ov->buf.size()),
        &dummy,
        ov.get());
    if (!ok) {
      DWORD err = GetLastError();
      if (err != ERROR_IO_PENDING) {
        pendingIo--;
        conn.writeInFlight = false;
        conn.osInFlightBytes = 0;
        SyncTelemetry(conn);
        auto ack = std::make_unique<JsEvent>();
        ack->type = JsEvent::Type::WriteAck;
        ack->connId = conn.id;
        ack->writeSeq = ov->writeSeq;
        ack->ok = false;
        ack->message = "WriteFile failed: " + FormatWin32Error(err);
        EmitEvent(std::move(ack));
        CloseConnection(conn);
        return;
      }
    }
    ov.release();
  }

  void CloseConnection(ConnState& conn) {
    if (!conn.closed) {
      conn.closed = true;
      if (conn.hPipe != INVALID_HANDLE_VALUE) {
        CancelIoEx(conn.hPipe, nullptr);
        CloseHandle(conn.hPipe);
        conn.hPipe = INVALID_HANDLE_VALUE;
      }
    }

    while (!conn.writeQueue.empty()) {
      PendingWriteChunk failed = std::move(conn.writeQueue.front());
      conn.writeQueue.pop_front();
      if (conn.nativeQueuedBytes >= failed.data.size()) {
        conn.nativeQueuedBytes -= failed.data.size();
      } else {
        conn.nativeQueuedBytes = 0;
      }
      auto ack = std::make_unique<JsEvent>();
      ack->type = JsEvent::Type::WriteAck;
      ack->connId = conn.id;
      ack->writeSeq = failed.writeSeq;
      ack->ok = false;
      ack->message = "Pipe connection closed before write flush";
      EmitEvent(std::move(ack));
    }
    conn.nativeQueuedBytes = 0;
    if (!conn.writeInFlight) {
      conn.osInFlightBytes = 0;
    }
    SyncTelemetry(conn);

    if (!conn.closeEmitted) {
      conn.closeEmitted = true;
      auto ev = std::make_unique<JsEvent>();
      ev->type = JsEvent::Type::Close;
      ev->connId = conn.id;
      EmitEvent(std::move(ev));
    }
  }

  void MaybeEraseConnection(uint64_t connId) {
    auto it = conns.find(connId);
    if (it != conns.end() && it->second->closed && !it->second->readInFlight && !it->second->writeInFlight) {
      {
        std::lock_guard<std::mutex> lock(telemetryMutex);
        connTelemetry.erase(connId);
      }
      conns.erase(it);
    }
  }

  void HandleAcceptCompletion(BOOL ok, DWORD err) {
    if (stopping || !ok) {
      (void)err;
      if (listenPipe != INVALID_HANDLE_VALUE) {
        CancelIoEx(listenPipe, nullptr);
        CloseHandle(listenPipe);
        listenPipe = INVALID_HANDLE_VALUE;
      }
      return;
    }

    HANDLE connectedPipe = listenPipe;
    listenPipe = INVALID_HANDLE_VALUE;

    uint64_t cid = nextConnId++;
    auto conn = std::make_unique<ConnState>();
    conn->id = cid;
    conn->hPipe = connectedPipe;
    {
      std::lock_guard<std::mutex> lock(telemetryMutex);
      connTelemetry.emplace(cid, conn->telemetry);
    }
    ConnState* connPtr = conn.get();
    conns.emplace(cid, std::move(conn));

    auto connEv = std::make_unique<JsEvent>();
    connEv->type = JsEvent::Type::Connection;
    connEv->connId = cid;
    EmitEvent(std::move(connEv));

    StartRead(*connPtr);
    MaybeEraseConnection(cid);

    // Prepare next listening pipe instance so concurrent local clients can connect safely
    std::string nextErr;
    HANDLE hNext = CreatePipeInstance(false, nextErr);
    if (hNext != INVALID_HANDLE_VALUE) {
      if (CreateIoCompletionPort(hNext, hIocp, KEY_PIPE_IO, 0) != nullptr) {
        listenPipe = hNext;
        if (!StartAccept(nextErr)) {
          CloseHandle(listenPipe);
          listenPipe = INVALID_HANDLE_VALUE;
        }
      } else {
        CloseHandle(hNext);
      }
    }
  }

  void HandleCommand(WorkerCommand& cmd) {
    switch (cmd.kind) {
      case CmdKind::Write: {
        auto it = conns.find(cmd.connId);
        if (it == conns.end() || it->second->closed) {
          auto ack = std::make_unique<JsEvent>();
          ack->type = JsEvent::Type::WriteAck;
          ack->connId = cmd.connId;
          ack->writeSeq = cmd.writeSeq;
          ack->ok = false;
          ack->message = "Pipe connection closed";
          EmitEvent(std::move(ack));
          return;
        }
        ConnState& conn = *it->second;
        if (cmd.data.size() > MAX_NATIVE_WRITE_QUEUE_BYTES ||
            conn.nativeQueuedBytes > MAX_NATIVE_WRITE_QUEUE_BYTES - cmd.data.size()) {
          auto ack = std::make_unique<JsEvent>();
          ack->type = JsEvent::Type::WriteAck;
          ack->connId = cmd.connId;
          ack->writeSeq = cmd.writeSeq;
          ack->ok = false;
          ack->message = "Native write queue overflow";
          EmitEvent(std::move(ack));
          CloseConnection(conn);
          MaybeEraseConnection(cmd.connId);
          return;
        }
        conn.nativeQueuedBytes += cmd.data.size();
        conn.writeQueue.push_back(PendingWriteChunk{std::move(cmd.data), cmd.writeSeq});
        SyncTelemetry(conn);
        StartNextWrite(conn);
        MaybeEraseConnection(cmd.connId);
        break;
      }
      case CmdKind::PauseRead: {
        auto it = conns.find(cmd.connId);
        if (it != conns.end() && !it->second->closed) {
          it->second->readPaused = true;
        }
        break;
      }
      case CmdKind::ResumeRead: {
        auto it = conns.find(cmd.connId);
        if (it != conns.end() && !it->second->closed) {
          it->second->readPaused = false;
          StartRead(*it->second);
          MaybeEraseConnection(cmd.connId);
        }
        break;
      }
      case CmdKind::DestroyConn: {
        auto it = conns.find(cmd.connId);
        if (it != conns.end()) {
          CloseConnection(*it->second);
          MaybeEraseConnection(cmd.connId);
        }
        break;
      }
      case CmdKind::Stop: {
        stopping = true;
        if (listenPipe != INVALID_HANDLE_VALUE) {
          CancelIoEx(listenPipe, nullptr);
          CloseHandle(listenPipe);
          listenPipe = INVALID_HANDLE_VALUE;
        }
        std::vector<uint64_t> ids;
        ids.reserve(conns.size());
        for (const auto& kv : conns) {
          ids.push_back(kv.first);
        }
        for (uint64_t cid : ids) {
          auto it = conns.find(cid);
          if (it != conns.end()) {
            CloseConnection(*it->second);
            MaybeEraseConnection(cid);
          }
        }
        break;
      }
    }
  }

  void HandleIoCompletion(IoOverlapped* ov, BOOL ok, DWORD err, DWORD bytes) {
    switch (ov->kind) {
      case IoOpKind::Accept: {
        HandleAcceptCompletion(ok, err);
        break;
      }
      case IoOpKind::Read: {
        auto it = conns.find(ov->connId);
        if (it == conns.end()) break;
        ConnState& conn = *it->second;
        conn.readInFlight = false;

        if (stopping || conn.closed || !ok || bytes == 0) {
          (void)err;
          CloseConnection(conn);
          MaybeEraseConnection(ov->connId);
          break;
        }

        auto ev = std::make_unique<JsEvent>();
        ev->type = JsEvent::Type::Data;
        ev->connId = ov->connId;
        ev->payload.assign(ov->buf.begin(), ov->buf.begin() + static_cast<ptrdiff_t>(bytes));
        EmitEvent(std::move(ev));

        StartRead(conn);
        MaybeEraseConnection(ov->connId);
        break;
      }
      case IoOpKind::Write: {
        auto it = conns.find(ov->connId);
        if (it == conns.end()) break;
        ConnState& conn = *it->second;
        conn.writeInFlight = false;
        conn.osInFlightBytes = 0;
        SyncTelemetry(conn);

        auto ack = std::make_unique<JsEvent>();
        ack->type = JsEvent::Type::WriteAck;
        ack->connId = ov->connId;
        ack->writeSeq = ov->writeSeq;
        ack->ok = (ok != FALSE);
        if (!ok) {
          ack->message = "WriteFile completion failed: " + FormatWin32Error(err);
        }
        EmitEvent(std::move(ack));

        if (!ok || stopping || conn.closed) {
          CloseConnection(conn);
          MaybeEraseConnection(ov->connId);
        } else {
          StartNextWrite(conn);
          MaybeEraseConnection(ov->connId);
        }
        break;
      }
    }
  }

  void WorkerLoop() {
    while (!stopping || pendingIo > 0) {
      DWORD bytes = 0;
      ULONG_PTR key = 0;
      LPOVERLAPPED pOv = nullptr;
      BOOL ok = GetQueuedCompletionStatus(hIocp, &bytes, &key, &pOv, INFINITE);
      DWORD err = ok ? ERROR_SUCCESS : GetLastError();
      if (pOv == nullptr) continue;

      if (key == KEY_COMMAND) {
        std::unique_ptr<WorkerCommand> cmd(reinterpret_cast<WorkerCommand*>(pOv));
        HandleCommand(*cmd);
        continue;
      }

      std::unique_ptr<IoOverlapped> ioOv(static_cast<IoOverlapped*>(pOv));
      if (pendingIo > 0) pendingIo--;
      HandleIoCompletion(ioOv.get(), ok, err, bytes);
    }
  }
};

void CallJsEventCallback(napi_env env, napi_value jsCallback, void* /*context*/, void* data) {
  std::unique_ptr<JsEvent> ev(static_cast<JsEvent*>(data));
  if (env == nullptr || jsCallback == nullptr || !ev) {
    return;
  }

  napi_value undefined;
  napi_get_undefined(env, &undefined);

  napi_value eventObj;
  napi_create_object(env, &eventObj);

  const char* typeStr = "error";
  switch (ev->type) {
    case JsEvent::Type::Connection: typeStr = "connection"; break;
    case JsEvent::Type::Data: typeStr = "data"; break;
    case JsEvent::Type::Close: typeStr = "close"; break;
    case JsEvent::Type::WriteAck: typeStr = "writeAck"; break;
    case JsEvent::Type::ServerError: typeStr = "error"; break;
  }

  napi_value typeVal;
  napi_create_string_utf8(env, typeStr, NAPI_AUTO_LENGTH, &typeVal);
  napi_set_named_property(env, eventObj, "type", typeVal);

  napi_value connIdVal;
  napi_create_double(env, static_cast<double>(ev->connId), &connIdVal);
  napi_set_named_property(env, eventObj, "connId", connIdVal);

  if (ev->type == JsEvent::Type::Data) {
    void* bufData = nullptr;
    napi_value bufferVal;
    napi_create_buffer_copy(
        env, ev->payload.size(), ev->payload.empty() ? nullptr : ev->payload.data(), &bufData, &bufferVal);
    napi_set_named_property(env, eventObj, "data", bufferVal);
  } else if (ev->type == JsEvent::Type::WriteAck) {
    napi_value seqVal;
    napi_create_double(env, static_cast<double>(ev->writeSeq), &seqVal);
    napi_set_named_property(env, eventObj, "writeSeq", seqVal);

    napi_value okVal;
    napi_get_boolean(env, ev->ok, &okVal);
    napi_set_named_property(env, eventObj, "ok", okVal);

    if (!ev->message.empty()) {
      napi_value msgVal;
      napi_create_string_utf8(env, ev->message.c_str(), NAPI_AUTO_LENGTH, &msgVal);
      napi_set_named_property(env, eventObj, "message", msgVal);
    }
  } else if (ev->type == JsEvent::Type::ServerError) {
    napi_value msgVal;
    napi_create_string_utf8(env, ev->message.c_str(), NAPI_AUTO_LENGTH, &msgVal);
    napi_set_named_property(env, eventObj, "message", msgVal);
  }

  napi_call_function(env, undefined, jsCallback, 1, &eventObj, nullptr);
}

void FinalizeServerContext(napi_env /*env*/, void* finalizeData, void* /*finalizeHint*/) {
  auto* ctx = static_cast<Win32PipeServerContext*>(finalizeData);
  delete ctx;
}

struct StopAsyncWork {
  Win32PipeServerContext* ctx;
  napi_deferred deferred;
  napi_async_work work;
  napi_ref selfRef;
};

void ExecuteStopWork(napi_env /*env*/, void* data) {
  auto* stopWork = static_cast<StopAsyncWork*>(data);
  stopWork->ctx->JoinWorkerAndCleanup();
}

void CompleteStopWork(napi_env env, napi_status status, void* data) {
  std::unique_ptr<StopAsyncWork> stopWork(static_cast<StopAsyncWork*>(data));
  if (stopWork->ctx->tsfn != nullptr) {
    napi_release_threadsafe_function(stopWork->ctx->tsfn, napi_tsfn_abort);
    stopWork->ctx->tsfn = nullptr;
  }

  napi_value undefined;
  napi_get_undefined(env, &undefined);
  if (status == napi_ok) {
    napi_resolve_deferred(env, stopWork->deferred, undefined);
  } else {
    napi_value errMsg;
    napi_value errObj;
    napi_create_string_utf8(env, "Failed stopping Win32 Named Pipe server", NAPI_AUTO_LENGTH, &errMsg);
    napi_create_error(env, nullptr, errMsg, &errObj);
    napi_reject_deferred(env, stopWork->deferred, errObj);
  }
  napi_delete_async_work(env, stopWork->work);
  if (stopWork->selfRef != nullptr) {
    napi_delete_reference(env, stopWork->selfRef);
  }
}

napi_value SnapshotToJsObject(napi_env env, const KernelSecuritySnapshot& snap) {
  napi_value obj;
  napi_create_object(env, &obj);

  napi_value pipeFlagsVal;
  napi_create_uint32(env, snap.pipeFlags, &pipeFlagsVal);
  napi_set_named_property(env, obj, "pipeFlags", pipeFlagsVal);

  napi_value rejectRemoteVal;
  napi_get_boolean(env, snap.rejectRemoteClients, &rejectRemoteVal);
  napi_set_named_property(env, obj, "rejectRemoteClients", rejectRemoteVal);

  napi_value firstInstanceVal;
  napi_get_boolean(env, snap.firstInstanceFlagUsed, &firstInstanceVal);
  napi_set_named_property(env, obj, "firstInstanceFlagUsed", firstInstanceVal);

  napi_value ownerSidVal;
  napi_create_string_utf8(env, snap.ownerSid.c_str(), NAPI_AUTO_LENGTH, &ownerSidVal);
  napi_set_named_property(env, obj, "ownerSid", ownerSidVal);

  napi_value currentSidVal;
  napi_create_string_utf8(env, snap.currentUserSid.c_str(), NAPI_AUTO_LENGTH, &currentSidVal);
  napi_set_named_property(env, obj, "currentUserSid", currentSidVal);

  napi_value sddlVal;
  napi_create_string_utf8(env, snap.sddl.c_str(), NAPI_AUTO_LENGTH, &sddlVal);
  napi_set_named_property(env, obj, "sddl", sddlVal);

  napi_value acesArr;
  napi_create_array_with_length(env, snap.daclAces.size(), &acesArr);
  for (size_t i = 0; i < snap.daclAces.size(); ++i) {
    napi_value aceObj;
    napi_create_object(env, &aceObj);

    napi_value sidVal;
    napi_create_string_utf8(env, snap.daclAces[i].sid.c_str(), NAPI_AUTO_LENGTH, &sidVal);
    napi_set_named_property(env, aceObj, "sid", sidVal);

    napi_value maskVal;
    napi_create_uint32(env, snap.daclAces[i].accessMask, &maskVal);
    napi_set_named_property(env, aceObj, "accessMask", maskVal);

    napi_value aceTypeVal;
    napi_create_uint32(env, snap.daclAces[i].aceType, &aceTypeVal);
    napi_set_named_property(env, aceObj, "aceType", aceTypeVal);

    napi_set_element(env, acesArr, static_cast<uint32_t>(i), aceObj);
  }
  napi_set_named_property(env, obj, "daclAces", acesArr);
  return obj;
}

napi_value ServerWrite(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  double connIdD = 0;
  double writeSeqD = 0;
  napi_get_value_double(env, args[0], &connIdD);
  napi_get_value_double(env, args[2], &writeSeqD);

  void* dataPtr = nullptr;
  size_t dataLen = 0;
  napi_get_buffer_info(env, args[1], &dataPtr, &dataLen);

  auto cmd = std::make_unique<WorkerCommand>();
  cmd->kind = CmdKind::Write;
  cmd->connId = static_cast<uint64_t>(connIdD);
  cmd->writeSeq = static_cast<uint64_t>(writeSeqD);
  if (dataPtr != nullptr && dataLen > 0) {
    const uint8_t* bytes = static_cast<const uint8_t*>(dataPtr);
    cmd->data.assign(bytes, bytes + dataLen);
  }

  bool posted = ctx != nullptr && ctx->PostCommand(std::move(cmd));
  napi_value ret;
  napi_get_boolean(env, posted, &ret);
  return ret;
}

napi_value ServerDestroyConn(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  double connIdD = 0;
  napi_get_value_double(env, args[0], &connIdD);

  auto cmd = std::make_unique<WorkerCommand>();
  cmd->kind = CmdKind::DestroyConn;
  cmd->connId = static_cast<uint64_t>(connIdD);

  bool posted = ctx != nullptr && ctx->PostCommand(std::move(cmd));
  napi_value ret;
  napi_get_boolean(env, posted, &ret);
  return ret;
}

napi_value ServerPauseRead(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  double connIdD = 0;
  napi_get_value_double(env, args[0], &connIdD);

  auto cmd = std::make_unique<WorkerCommand>();
  cmd->kind = CmdKind::PauseRead;
  cmd->connId = static_cast<uint64_t>(connIdD);

  bool posted = ctx != nullptr && ctx->PostCommand(std::move(cmd));
  napi_value ret;
  napi_get_boolean(env, posted, &ret);
  return ret;
}

napi_value ServerResumeRead(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  double connIdD = 0;
  napi_get_value_double(env, args[0], &connIdD);

  auto cmd = std::make_unique<WorkerCommand>();
  cmd->kind = CmdKind::ResumeRead;
  cmd->connId = static_cast<uint64_t>(connIdD);

  bool posted = ctx != nullptr && ctx->PostCommand(std::move(cmd));
  napi_value ret;
  napi_get_boolean(env, posted, &ret);
  return ret;
}

napi_value ServerGetWriteTelemetry(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value thisVal;
  napi_get_cb_info(env, info, &argc, args, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  double connIdD = 0;
  napi_get_value_double(env, args[0], &connIdD);

  size_t nativeQueued = 0;
  size_t osInFlight = 0;
  if (ctx != nullptr) {
    ctx->GetWriteTelemetry(static_cast<uint64_t>(connIdD), nativeQueued, osInFlight);
  }

  napi_value obj;
  napi_create_object(env, &obj);

  napi_value nativeVal;
  napi_create_double(env, static_cast<double>(nativeQueued), &nativeVal);
  napi_set_named_property(env, obj, "nativeQueuedBytes", nativeVal);

  napi_value osVal;
  napi_create_double(env, static_cast<double>(osInFlight), &osVal);
  napi_set_named_property(env, obj, "osInFlightBytes", osVal);

  return obj;
}

napi_value ServerGetSecurityInfo(napi_env env, napi_callback_info info) {
  napi_value thisVal;
  napi_get_cb_info(env, info, nullptr, nullptr, &thisVal, nullptr);
  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));
  if (ctx == nullptr) {
    napi_throw_error(env, nullptr, "Server handle is disposed");
    return nullptr;
  }
  return SnapshotToJsObject(env, ctx->initialSecuritySnapshot);
}

napi_value ServerStop(napi_env env, napi_callback_info info) {
  napi_value thisVal;
  napi_get_cb_info(env, info, nullptr, nullptr, &thisVal, nullptr);

  Win32PipeServerContext* ctx = nullptr;
  napi_unwrap(env, thisVal, reinterpret_cast<void**>(&ctx));

  napi_value promise;
  napi_deferred deferred;
  napi_create_promise(env, &deferred, &promise);

  if (ctx == nullptr) {
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    napi_resolve_deferred(env, deferred, undefined);
    return promise;
  }

  auto stopCmd = std::make_unique<WorkerCommand>();
  stopCmd->kind = CmdKind::Stop;
  ctx->PostCommand(std::move(stopCmd));

  napi_value workName;
  napi_create_string_utf8(env, "Win32PipeServerStop", NAPI_AUTO_LENGTH, &workName);
  napi_ref selfRef = nullptr;
  napi_create_reference(env, thisVal, 1, &selfRef);
  auto* stopWork = new StopAsyncWork{ctx, deferred, nullptr, selfRef};
  napi_create_async_work(
      env, nullptr, workName, ExecuteStopWork, CompleteStopWork, stopWork, &stopWork->work);
  napi_queue_async_work(env, stopWork->work);

  return promise;
}

napi_value CreateNamedPipeServer(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  if (argc < 2) {
    napi_throw_type_error(env, nullptr, "Expected (pipePath, eventCallback)");
    return nullptr;
  }

  size_t strLen = 0;
  napi_get_value_string_utf8(env, args[0], nullptr, 0, &strLen);
  std::string pipePath(strLen, '\0');
  napi_get_value_string_utf8(env, args[0], pipePath.data(), strLen + 1, &strLen);

  napi_value workName;
  napi_create_string_utf8(env, "Win32NamedPipeEvents", NAPI_AUTO_LENGTH, &workName);

  napi_threadsafe_function tsfn = nullptr;
  napi_status tsfnStatus = napi_create_threadsafe_function(
      env,
      args[1],
      nullptr,
      workName,
      0,  // unlimited non-blocking queue prevents shutdown deadlock
      1,
      nullptr,
      nullptr,
      nullptr,
      CallJsEventCallback,
      &tsfn);
  if (tsfnStatus != napi_ok || tsfn == nullptr) {
    napi_throw_error(env, nullptr, "Failed creating threadsafe callback for Win32 pipe server");
    return nullptr;
  }

  auto* ctx = new Win32PipeServerContext();
  std::string errOut;
  if (!ctx->Start(pipePath, tsfn, errOut)) {
    napi_release_threadsafe_function(tsfn, napi_tsfn_abort);
    delete ctx;
    napi_throw_error(env, "EWIN32PIPE", errOut.c_str());
    return nullptr;
  }

  napi_value serverObj;
  napi_create_object(env, &serverObj);
  napi_wrap(env, serverObj, ctx, FinalizeServerContext, nullptr, nullptr);

  napi_value fnWrite, fnDestroyConn, fnPauseRead, fnResumeRead, fnGetWriteTelemetry, fnStop, fnSecurityInfo;
  napi_create_function(env, "write", NAPI_AUTO_LENGTH, ServerWrite, nullptr, &fnWrite);
  napi_create_function(env, "destroyConnection", NAPI_AUTO_LENGTH, ServerDestroyConn, nullptr, &fnDestroyConn);
  napi_create_function(env, "pauseRead", NAPI_AUTO_LENGTH, ServerPauseRead, nullptr, &fnPauseRead);
  napi_create_function(env, "resumeRead", NAPI_AUTO_LENGTH, ServerResumeRead, nullptr, &fnResumeRead);
  napi_create_function(env, "getWriteTelemetry", NAPI_AUTO_LENGTH, ServerGetWriteTelemetry, nullptr, &fnGetWriteTelemetry);
  napi_create_function(env, "stop", NAPI_AUTO_LENGTH, ServerStop, nullptr, &fnStop);
  napi_create_function(env, "getSecurityInfo", NAPI_AUTO_LENGTH, ServerGetSecurityInfo, nullptr, &fnSecurityInfo);

  napi_set_named_property(env, serverObj, "write", fnWrite);
  napi_set_named_property(env, serverObj, "destroyConnection", fnDestroyConn);
  napi_set_named_property(env, serverObj, "pauseRead", fnPauseRead);
  napi_set_named_property(env, serverObj, "resumeRead", fnResumeRead);
  napi_set_named_property(env, serverObj, "getWriteTelemetry", fnGetWriteTelemetry);
  napi_set_named_property(env, serverObj, "stop", fnStop);
  napi_set_named_property(env, serverObj, "getSecurityInfo", fnSecurityInfo);

  return serverObj;
}

napi_value GetCurrentUserSid(napi_env env, napi_callback_info /*info*/) {
  OwnedSecurity sec;
  std::string errOut;
  if (!BuildCurrentUserSecurity(sec, errOut)) {
    napi_throw_error(env, nullptr, errOut.c_str());
    return nullptr;
  }

  LPWSTR sidStrW = nullptr;
  if (!ConvertSidToStringSidW(sec.UserSid(), &sidStrW)) {
    napi_throw_error(env, nullptr, FormatWin32Error(GetLastError()).c_str());
    return nullptr;
  }
  std::string sidUtf8 = WideToUtf8(sidStrW);
  LocalFree(sidStrW);

  napi_value result;
  napi_create_string_utf8(env, sidUtf8.c_str(), NAPI_AUTO_LENGTH, &result);
  return result;
}

}  // namespace

NAPI_MODULE_INIT() {
  napi_value fnCreate, fnCurrentSid;
  napi_create_function(env, "createNamedPipeServer", NAPI_AUTO_LENGTH, CreateNamedPipeServer, nullptr, &fnCreate);
  napi_create_function(env, "getCurrentUserSid", NAPI_AUTO_LENGTH, GetCurrentUserSid, nullptr, &fnCurrentSid);

  napi_set_named_property(env, exports, "createNamedPipeServer", fnCreate);
  napi_set_named_property(env, exports, "getCurrentUserSid", fnCurrentSid);
  return exports;
}
