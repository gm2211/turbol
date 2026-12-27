/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import com.gm2211.turbol.endpoints.TurbulenceEndpoint
import com.gm2211.turbol.util.BaseTest

import java.nio.file.{Files, Path}
import java.time.Instant
import java.time.temporal.ChronoUnit

class TileFilesTest extends BaseTest {
  import TurbulenceTestData.*

  private val now = Instant.now().truncatedTo(ChronoUnit.HOURS)
  private def nowcast(minutes: Long) =
    uniformFrame(FrameKind.Nowcast, now.plus(minutes, ChronoUnit.MINUTES), Map(35000 -> 0.2))
  private def linked(dir: Path): String = Files.readSymbolicLink(dir.resolve("latest")).toString

  test("deployment/map-tiles-off-jvm: prewarmed tiles are saved by frame id, and 'latest' links to them") {
    val dir = Files.createTempDirectory("turbol-tiles")
    val files = new TileFiles(Some(dir))
    val frame = nowcast(0)
    TileRenderer().prewarm(frame, None, save = (z, x, y, png) => files.write(frame.id, 35000, z, x, y, png))
    files.pointLatest(frame.id, current = true)
    val saved = Files.walk(dir.resolve(frame.id)).filter(_.toString.endsWith(".png")).count()
    saved should be > 0L
    linked(dir) shouldBe frame.id
    Files.isDirectory(dir.resolve("latest").resolve("35000/4")) shouldBe true
    // Never outside the directory, and nothing without one.
    files.write("../escape", 35000, 4, 1, 1, Array[Byte](1))
    Files.exists(dir.resolve("../escape")) shouldBe false
    new TileFiles(None).write(frame.id, 35000, 4, 1, 1, Array[Byte](1))
  }

  test("deployment/map-tiles-off-jvm: a tile request still rendering for the old nowcast never moves 'latest' back") {
    val dir = Files.createTempDirectory("turbol-tiles")
    val files = new TileFiles(Some(dir))
    val store = new TurbulenceStore
    def publicId() = TurbulenceEndpoint.frameId(store.current.nowcast.get, store.current)
    store.setNowcast(nowcast(0))
    val old = publicId()
    // A request for /tiles/latest takes the old frame; the next nowcast arrives and is linked while it renders.
    store.setNowcast(nowcast(15))
    val next = publicId()
    files.pointLatest(next, TurbulenceEndpoint.isCurrentNowcast(store, next))
    files.pointLatest(old, TurbulenceEndpoint.isCurrentNowcast(store, old))
    linked(dir) shouldBe next
  }
}
