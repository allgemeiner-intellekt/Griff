#pragma once

#include <libproc.h>
#include <sys/resource.h>
#include <cstdint>

struct ProcessMemory {
  uint64_t physFootprintBytes;
  uint64_t peakPhysFootprintBytes;
};

// phys_footprint is the kernel's own accounting and what Activity Monitor shows
// as Memory: unlike RSS it includes compressed and swapped pages. One syscall,
// allowed for processes of the same user.
inline bool ReadProcessMemory(pid_t pid, ProcessMemory *out) {
  struct rusage_info_v4 info = {};
  if (proc_pid_rusage(pid, RUSAGE_INFO_V4, reinterpret_cast<rusage_info_t *>(&info)) != 0) {
    return false;
  }
  out->physFootprintBytes = info.ri_phys_footprint;
  out->peakPhysFootprintBytes = info.ri_lifetime_max_phys_footprint;
  return true;
}
