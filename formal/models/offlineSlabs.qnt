// The phone never takes into use a Flight Pack that is short of a slab (frontend/src/fly/sync.ts).
//
// State            -> code
//   slabs          -> the FlyStore's stored slabs (fly/db.ts)
//   aPack/aPending -> flight A's `manifest` and `pending`, as sets of slab URLs
//   bThere         -> whether flight B is still saved; its pack shares slab 1 with A's next pack
//   sync           -> where syncFlight(A) is
//   cleaner        -> where a cleanUp() is, with the slabs it decided to keep
// Actions          -> code
//   savePending, list   -> syncFlight's first `exclusively` block: savePack({pending}), then hasSlab per frame
//   download            -> the workers: fetch, then store.putSlab
//   switchPack          -> usePack: verify every slab, then savePack({manifest, pending: undefined})
//   otherTabReplaces    -> another tab's syncFlight(A) finding a newer manifest (slab 3)
//   removeB             -> removeFlight: store.deleteFlight
//   readKeep, delete, done -> cleanUp: referencedSlabs(flights), then deleteSlab per unlisted slab
// LOCK is `exclusively` (Web Locks); VERIFY is usePack's hasSlab check.
module slabs {
  const LOCK: bool
  const VERIFY: bool

  pure val oldPack = Set(0)
  pure val newPack = Set(1, 2)
  pure val bPack = Set(1)

  var slabs: Set[int]
  var aPack: Set[int]
  var aPending: Set[int]
  var bThere: bool
  var sync: str
  var missing: Set[int]
  var cleaner: str
  var keep: Set[int]

  action init = all {
    slabs' = Set(0, 1),
    aPack' = oldPack,
    aPending' = Set(),
    bThere' = true,
    sync' = "start",
    missing' = Set(),
    cleaner' = "idle",
    keep' = Set(),
  }

  // The lock is free unless a clean-up holds it (the sync's locked blocks are each one step).
  val free = not(LOCK) or cleaner == "idle"
  // With the lock, listing follows saving inside one block, so no clean-up starts between them.
  val syncHoldsLock = LOCK and sync == "saved"

  action savePending = all {
    sync == "start", free,
    aPending' = newPack, sync' = "saved",
    slabs' = slabs, aPack' = aPack, bThere' = bThere, missing' = missing, cleaner' = cleaner, keep' = keep,
  }

  action list = all {
    sync == "saved", free,
    missing' = newPack.exclude(slabs), sync' = "downloading",
    slabs' = slabs, aPack' = aPack, aPending' = aPending, bThere' = bThere, cleaner' = cleaner, keep' = keep,
  }

  action download = all {
    sync == "downloading",
    nondet s = oneOf(missing.union(Set(-1)))
    all {
      s != -1,
      slabs' = slabs.union(Set(s)),
      missing' = missing.exclude(Set(s)),
    },
    aPack' = aPack, aPending' = aPending, bThere' = bThere, sync' = sync, cleaner' = cleaner, keep' = keep,
  }

  action switchPack = all {
    sync == "downloading", missing == Set(), free,
    if (not(VERIFY) or newPack.subseteq(slabs))
      all { aPack' = newPack, aPending' = Set(), sync' = "done" }
    else
      all { aPack' = aPack, aPending' = aPending, sync' = "refused" },
    slabs' = slabs, bThere' = bThere, missing' = missing, cleaner' = cleaner, keep' = keep,
  }

  action otherTabReplaces = all {
    sync == "downloading", free,
    aPending' = Set(3),
    slabs' = slabs, aPack' = aPack, bThere' = bThere, sync' = sync, missing' = missing, cleaner' = cleaner, keep' = keep,
  }

  action removeB = all {
    bThere,
    bThere' = false,
    slabs' = slabs, aPack' = aPack, aPending' = aPending, sync' = sync, missing' = missing, cleaner' = cleaner, keep' = keep,
  }

  action readKeep = all {
    cleaner == "idle", not(syncHoldsLock),
    keep' = aPack.union(aPending).union(if (bThere) bPack else Set()),
    cleaner' = "deleting",
    slabs' = slabs, aPack' = aPack, aPending' = aPending, bThere' = bThere, sync' = sync, missing' = missing,
  }

  action delete = all {
    cleaner == "deleting",
    nondet s = oneOf(slabs.exclude(keep).union(Set(-1)))
    all {
      s != -1,
      slabs' = slabs.exclude(Set(s)),
    },
    aPack' = aPack, aPending' = aPending, bThere' = bThere, sync' = sync, missing' = missing, cleaner' = cleaner, keep' = keep,
  }

  action cleaned = all {
    cleaner == "deleting", slabs.subseteq(keep),
    cleaner' = "idle", keep' = Set(),
    slabs' = slabs, aPack' = aPack, aPending' = aPending, bThere' = bThere, sync' = sync, missing' = missing,
  }

  // Nothing left to do: stay put.
  action rest = all {
    slabs' = slabs, aPack' = aPack, aPending' = aPending, bThere' = bThere, sync' = sync, missing' = missing,
    cleaner' = cleaner, keep' = keep,
  }

  action step = any {
    savePending, list, download, switchPack, otherTabReplaces, removeB, readKeep, delete, cleaned, rest,
  }

  val packInUseIsWhole = aPack.subseteq(slabs) and (bThere implies bPack.subseteq(slabs))
}

module offlineSlabs {
  import slabs(LOCK = true, VERIFY = true).*
}

module offlineSlabsNoLock {
  import slabs(LOCK = false, VERIFY = true).*
}

module offlineSlabsNoVerify {
  import slabs(LOCK = true, VERIFY = false).*
}
