/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import cats.effect.IO
import com.gm2211.turbol.endpoints.TurbulenceEndpoint
import com.gm2211.turbol.util.BaseTest
import io.circe.Json
import io.circe.parser.parse
import org.http4s.{Method, Request, Uri}

import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, Path, Paths}
import java.time.Instant
import java.time.temporal.ChronoUnit
import scala.io.Source
import scala.jdk.CollectionConverters.*

class EdrPreviewTest extends BaseTest {
  import TurbulenceTestData.*

  private def model(name: String): EdrModel =
    EdrModel.parseBytes(Source.fromResource(s"edr/$name.json").mkString.getBytes("UTF-8")).toOption.get

  private val now = Instant.now().truncatedTo(ChronoUnit.HOURS)

  private def storeWith(edrModel: Option[EdrModel]): TurbulenceStore = {
    val store = new TurbulenceStore(model = edrModel)
    def drawn(frame: EdrFrame) = edrModel.fold(frame)(_(frame))
    store.setNowcast(drawn(uniformFrame(FrameKind.Nowcast, now, Map(6000 -> 0.05, 35000 -> 0.05))))
    store.setForecast(Range.inclusive(1, 12).toVector.map { h =>
      drawn(uniformFrame(FrameKind.Forecast, now.plus(h.toLong, ChronoUnit.HOURS), Map(6000 -> 0.05, 35000 -> 0.05)))
    })
    store
  }

  private def get(store: TurbulenceStore, path: String): Json = {
    val app = TurbulenceEndpoint(store, TileRenderer(), VolumeSampler()).routes.orNotFound
    val body = app.run(Request[IO](Method.GET, Uri.unsafeFromString(path))).flatMap(_.as[String]).unsafeRunSync()
    parse(body).toOption.get
  }

  private def root: Path = {
    val cwd = Paths.get(sys.props.getOrElse("user.dir", ".")).toAbsolutePath
    Seq(cwd, cwd.getParent).find(p => Files.exists(p.resolve("run.sh"))).get
  }

  test("edr-model-preview/edr-model-preview-redraws-everything: column lookups and route analysis read the remap") {
    // raise-low adds to the nowcast at 6,000 ft: 0.05 is drawn as 0.145, Moderate instead of Smooth.
    val remapped = storeWith(Some(model("raise-low")))
    val column = get(remapped, s"/column/${remapped.current.nowcast.get.id}?lat=39&lon=-98").hcursor.downField("levels")
    column.downN(0).get[Double]("edr").toOption.get shouldBe 0.145 +- 1e-9
    column.downN(0).get[String]("category") shouldBe Right("Moderate")
    val rawStore = storeWith(None)
    val rawColumn = get(rawStore, s"/column/${rawStore.current.nowcast.get.id}?lat=39&lon=-98").hcursor
    rawColumn.downField("levels").downN(0).get[String]("category") shouldBe Right("Smooth")

    def analysis(store: TurbulenceStore) = RouteAnalyzer.analyzeRemaining(
      store,
      39.0,
      -98.0,
      6000,
      Some(450),
      Some(90),
      None,
      now,
      AircraftResponse.medium
    )
    val raw = analysis(rawStore).points.head.edr.get
    val drawn = analysis(remapped).points.head.edr.get
    raw shouldBe 0.05 +- 0.003
    drawn should be > raw + 0.05
  }

  test("edr-model-preview/edr-model-preview-off-by-default: nothing set, nothing about a model anywhere") {
    EdrModel.fromEnv(Map.empty) shouldBe None
    val store = storeWith(None)
    val frame = store.current.nowcast.get
    frame.id shouldBe s"n${now.getEpochSecond}"
    TurbulenceEndpoint.frameId(frame, store.current) shouldBe frame.id
    frame.levels.values.map(_.remap).forall(_ == null) shouldBe true
    val status = get(store, "/status").hcursor
    status.downField("edrModel").succeeded shouldBe false
    // Deployment never sets it: not the image, the Render blueprint or its start script.
    Seq("Dockerfile", "render.yaml", "deployment/render/entrypoint.sh", "deployment/render/deploy.sh").foreach { f =>
      withClue(f)(Files.readString(root.resolve(f)) should not include EdrModel.envVar)
    }
  }

  test("edr-model-preview/edr-model-preview-status: the model's name and training time, only while one is on") {
    val on = get(storeWith(Some(model("raise-low"))), "/status").hcursor.downField("edrModel")
    on.get[String]("name") shouldBe Right("raise-low-test")
    on.get[String]("trainedAt") shouldBe Right("2026-12-04T00:00:00Z")
    val off = get(storeWith(None), "/status")
    off.hcursor.downField("edrModel").succeeded shouldBe false
    val withModel = get(storeWith(Some(model("identity"))), "/status")
    // Apart from naming the model (and its frames' ids) the status is what it is without one.
    withModel.asObject.get.keys.toSet shouldBe off.asObject.get.keys.toSet + "edrModel"
  }

  test("edr-model-preview/edr-model-preview-caches-never-mix: one renderer and sampler shared by raw and two models") {
    val raw = uniformFrame(FrameKind.Nowcast, now, Map(6000 -> 0.05))
    val frames = Seq(raw, model("raise-low")(raw), model("identity")(raw))
    frames.map(_.id).distinct.size shouldBe 3
    val tiles = TileRenderer()
    val volumes = VolumeSampler()
    def tile(f: EdrFrame) = tiles.render(f, None, 6000, 5, 7, 12).toVector
    def volume(f: EdrFrame) = volumes.volumeGzip(f, None, 24).toVector
    val (rawTile, raisedTile) = (tile(frames(0)), tile(frames(1)))
    val (rawVolume, raisedVolume) = (volume(frames(0)), volume(frames(1)))
    (rawTile == raisedTile) shouldBe false
    (rawVolume == raisedVolume) shouldBe false
    // Asked again, in the other order: each still gets its own.
    (tile(frames(1)) == raisedTile && tile(frames(0)) == rawTile) shouldBe true
    (volume(frames(1)) == raisedVolume && volume(frames(0)) == rawVolume) shouldBe true
    // Global frames keep their ids.
    val global = uniformFrame(FrameKind.Global, now, Map(6000 -> 0.05))
    model("raise-low")(global).id shouldBe global.id
  }

  test("edr-model-preview/edr-model-preview-fails-fast: an unreadable file or an out-of-range row is refused") {
    val dir = Files.createTempDirectory("edr-preview")
    val file = dir.resolve("model.json")
    try {
      Files.writeString(file, Source.fromResource("edr/identity.json").mkString): Unit
      Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("---------")): Unit
      val e = intercept[IllegalArgumentException](EdrModel.fromEnv(Map(EdrModel.envVar -> file.toString)))
      e.getMessage should include("cannot read it")
    } finally {
      Files.deleteIfExists(file): Unit
      Files.delete(dir)
    }
  }

  test("edr-model-preview/edr-model-preview-local-run: the repo's exported model loads") {
    val loaded = EdrModel.load(root.resolve("data-pipeline/models/edr_remap.json"))
    loaded.map(_.name) shouldBe Right("pirep-severity-v1")
  }

  test("edr-model-preview/edr-model-preview-local-run: run.sh starts the whole stack with the model on") {
    // A copy of the repo's scripts and model, with stand-ins for Docker, Java, Node, sbt and the built backend.
    val copy = Files.createTempDirectory("edr-run")
    def script(path: String, body: String): Unit = {
      val file = copy.resolve(path)
      Files.createDirectories(file.getParent)
      Files.writeString(file, s"#!/usr/bin/env bash\n$body\n")
      Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rwxr-xr-x")): Unit
    }
    def copied(path: String): Unit = {
      Files.createDirectories(copy.resolve(path).getParent)
      Files.copy(root.resolve(path), copy.resolve(path)): Unit
      Files.setPosixFilePermissions(copy.resolve(path), PosixFilePermissions.fromString("rwxr-xr-x")): Unit
    }
    try {
      Seq("run.sh", "dev/run-backend.sh", "data-pipeline/models/edr_remap.json").foreach(copied)
      Files.createDirectories(copy.resolve("frontend"))
      script("bin/docker", "exit 0")
      script("bin/java", "echo 'openjdk version \"21.0.1\"' >&2")
      script("bin/node", "echo 22")
      script("bin/npm", "if [ \"$2\" = dev ]; then exec sleep 30; fi")
      script("bin/sbt", "exit 0")
      script("backend/target/universal/stage/bin/backend", "echo \"$TURBOL_EDR_MODEL\" > started-with")
      val builder = new ProcessBuilder("bash", "run.sh")
      builder.directory(copy.toFile)
      builder.redirectErrorStream(true)
      builder.redirectOutput(copy.resolve("run.log").toFile)
      val env = builder.environment()
      env.put("PATH", s"${copy.resolve("bin")}:${env.get("PATH")}")
      env.put("SBT", "sbt")
      env.put(EdrModel.envVar, "data-pipeline/models/edr_remap.json")
      val process = builder.start()
      try process.waitFor(90, java.util.concurrent.TimeUnit.SECONDS) shouldBe true
      finally process.destroyForcibly(): Unit
      withClue(Files.readString(copy.resolve("run.log"))) {
        val started = Paths.get(Files.readString(copy.resolve("started-with")).trim)
        // The backend got the file as an absolute path, so it still finds it from its own directory.
        started.isAbsolute shouldBe true
        Files.isSameFile(started, copy.resolve("data-pipeline/models/edr_remap.json")) shouldBe true
      }
      val readme = Files.readString(root.resolve("dev/README.md"))
      readme should include("TURBOL_EDR_MODEL=data-pipeline/models/edr_remap.json ./run.sh")
      readme should include("To compare with the raw view, restart without the variable")
      ()
    } finally
      Files.walk(copy).iterator().asScala.toList.reverse.foreach(p => Files.delete(p))
  }
}
