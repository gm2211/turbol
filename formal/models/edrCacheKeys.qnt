// Caches that outlive a server (the browser, TURBOL_TILE_DIR, nginx) across restarts with the EDR model preview
// switched on, off or changed.
//
// Model -> code:
//   model       TurbulenceStore.model (EdrModel.fromEnv at start-up): 0 none, else which file
//   key         EdrFrame.id, which TileRenderer, VolumeSampler, TurbulenceEndpoint.frameId, TileFiles and Flight Pack
//               slab URLs are keyed by; EdrModel.apply appends the file's hash (modelTag) to it
//   request     a tile or volume asked for under a frame id: taken from a cache if it has that id, else drawn
//   restart     the server starts again with another TURBOL_EDR_MODEL; the caches are still there
//
// TAGGED = false leaves the model's hash out of the id.
module edrCacheKeysBase {
  const TAGGED: bool

  pure val FRAMES = Set(1, 2)
  pure val MODELS = Set(0, 1, 2)

  var model: int
  var cache: (int, int) -> int   // (frame, tag) -> the model it was drawn with; -1: not there
  var mixed: bool

  action init = all {
    model' = 0,
    cache' = tuples(FRAMES, MODELS).mapBy(_ => -1),
    mixed' = false,
  }

  action restart = {
    nondet m = MODELS.oneOf()
    all { model' = m, cache' = cache, mixed' = mixed }
  }

  action request = {
    nondet f = FRAMES.oneOf()
    val key = (f, if (TAGGED) model else 0)
    val hit = cache.get(key) != -1
    all {
      cache' = if (hit) cache else cache.set(key, model),
      mixed' = (mixed or (hit and cache.get(key) != model)),
      model' = model,
    }
  }

  action step = any { restart, request }

  val neverMixed = not(mixed)
}

module edrCacheKeys {
  import edrCacheKeysBase(TAGGED = true).*
}

module edrCacheKeysUntagged {
  import edrCacheKeysBase(TAGGED = false).*
}
