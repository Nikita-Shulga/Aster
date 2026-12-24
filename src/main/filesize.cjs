'use strict';
// The space a file really takes on its drive. The size a file reports can be far larger: online-only files
// (OneDrive, iCloud Drive) take no space here, and virtual disks such as Docker's are mostly empty. Counting the
// reported size would show folders bigger than the drive and promise space that deleting can't free.
const CLUSTER = 4096; // smaller files live in one block (or in the file table): their own size is close enough

// logical: true on drives that never report used blocks (some network shares); the reported size is used there.
function diskSize(st, logical = false) {
  if (logical || st.size < CLUSTER || !Number.isFinite(st.blocks)) return st.size;
  return Math.min(st.size, st.blocks * 512);
}

// A file whose content is only in the cloud: reading it would download it.
const onlineOnly = st => st.size >= CLUSTER && st.blocks === 0;

module.exports = {diskSize, onlineOnly, CLUSTER};
