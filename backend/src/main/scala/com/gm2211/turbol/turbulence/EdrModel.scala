/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.turbulence

import io.circe.{Decoder, Json}
import io.circe.parser.parse

import java.nio.file.{Files, Path, Paths}
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

/**
 * A lookup table from raw GTG EDR to "PIREP-calibrated" EDR, per frame kind and altitude, for the local model preview
 * (TURBOL_EDR_MODEL, see dev/README.md). Off unless the variable names a file: nothing in production sets it.
 *
 * The file is exported by data-pipeline (data-pipeline/models/edr_remap.json):
 * {{{
 * {"version": 1, "name": "...", "trained_at": "<ISO UTC>", "edr_step": 0.005,
 *  "altitudes_ft": [2000, 6000, ...],
 *  "tables": {"nowcast": [[255 numbers] per altitude], "forecast": [[255 numbers] per altitude]}}
 * }}}
 * `tables(kind)(a)(i)` is the remapped EDR for raw EDR `i * 0.005` at `altitudes_ft(a)`. Because [[EdrLayer]] stores EDR
 * in one byte, a layer's whole remap is a 256-entry byte table ([[byteTable]]): interpolated linearly between the two
 * bracketing altitude rows (clamped outside them) and applied when a byte is read, so the memory-mapped files on disk
 * stay raw and are never copied onto the heap. [[FrameKind.Global]] frames are left alone.
 *
 * @param tag
 *   short hash of the file, appended to the id of every remapped frame (see [[EdrFrame.modelTag]]) so a remapped tile
 *   or volume can never be served, cached or stored under a raw frame's id, or under another model's
 */
final class EdrModel private (
  val name: String,
  val trainedAt: String,
  val tag: String,
  altitudesFt: Vector[Double],
  tables: Map[FrameKind, Vector[Array[Double]]]
) {
  private val byteTables = new ConcurrentHashMap[(FrameKind, Int), Array[Byte]]()

  /** The 256-entry remap (raw byte to remapped byte) for a layer of `kind` at `levelFt`; missing stays missing. */
  def byteTable(kind: FrameKind, levelFt: Int): Array[Byte] =
    byteTables.computeIfAbsent((kind, levelFt), _ => buildByteTable(kind, levelFt))

  private def buildByteTable(kind: FrameKind, levelFt: Int): Array[Byte] = {
    val rows = tables(kind)
    val hi = altitudesFt.indexWhere(_ >= levelFt)
    // Clamp below the first and above the last altitude; otherwise blend the two bracketing rows.
    val (lo, up, w) =
      if (hi == 0) (0, 0, 0.0)
      else if (hi < 0) (rows.size - 1, rows.size - 1, 0.0)
      else (hi - 1, hi, (levelFt - altitudesFt(hi - 1)) / (altitudesFt(hi) - altitudesFt(hi - 1)))
    val out = new Array[Byte](256)
    out(EdrModel.entries) = EdrLayer.missing
    var i = 0
    while (i < EdrModel.entries) {
      val v = rows(lo)(i) + w * (rows(up)(i) - rows(lo)(i))
      out(i) = EdrLayer.encode(v.toFloat)
      i += 1
    }
    out
  }

  /** The frame drawn through this model's table for its kind and level; Global frames come back unchanged. */
  def apply(frame: EdrFrame): EdrFrame =
    if (frame.kind == FrameKind.Global) frame
    else
      frame.copy(
        levels = frame.levels.map { case (level, layer) => level -> layer.copy(remap = byteTable(frame.kind, level)) },
        modelTag = tag
      )
}

object EdrModel {
  val envVar = "TURBOL_EDR_MODEL"
  val entries = 255
  private val step = 0.005
  /** The largest EDR a byte can hold ([[EdrLayer.encode]] tops out at code 254). */
  private val maxEdr = 254 / 200.0
  private val kinds = Seq("nowcast" -> FrameKind.Nowcast, "forecast" -> FrameKind.Forecast)

  /** Off (None) unless TURBOL_EDR_MODEL is set and non-empty; set but unusable throws, so the server never starts unmodelled. */
  def fromEnv(env: Map[String, String] = sys.env): Option[EdrModel] =
    env.get(envVar).map(_.trim).filter(_.nonEmpty).map { path =>
      load(Paths.get(path)).fold(msg => throw IllegalArgumentException(s"$envVar=$path: $msg"), identity)
    }

  def load(path: Path): Either[String, EdrModel] =
    if (!Files.isRegularFile(path)) Left(s"no such file (the working directory is ${Paths.get("").toAbsolutePath})")
    else
      try {
        val bytes = Files.readAllBytes(path)
        parseBytes(bytes)
      } catch { case e: java.io.IOException => Left(s"cannot read it: ${e.getMessage}") }

  def parseBytes(bytes: Array[Byte]): Either[String, EdrModel] = {
    val hash = MessageDigest.getInstance("SHA-256").digest(bytes).take(4).map(b => f"${b & 0xff}%02x").mkString
    parse(String(bytes, "UTF-8")).left.map(e => s"not valid JSON: ${e.message}").flatMap(fromJson(_, s"m$hash"))
  }

  private def fromJson(json: Json, tag: String): Either[String, EdrModel] = {
    val c = json.hcursor
    def field[A: Decoder](key: String): Either[String, A] =
      c.downField(key).as[A].left.map(e => s"bad or missing '$key': ${e.message}")
    for {
      version <- field[Int]("version")
      _ <- Either.cond(version == 1, (), s"unsupported version $version (expected 1)")
      name <- field[String]("name")
      _ <- Either.cond(name.trim.nonEmpty, (), "'name' is empty")
      trainedAt <- field[String]("trained_at")
      _ <- Either.cond(trainedAt.trim.nonEmpty, (), "'trained_at' is empty")
      edrStep <- field[Double]("edr_step")
      _ <- Either.cond(math.abs(edrStep - step) < 1e-9, (), s"edr_step is $edrStep, expected $step")
      altitudes <- field[Vector[Double]]("altitudes_ft")
      _ <- Either.cond(altitudes.nonEmpty, (), "'altitudes_ft' is empty")
      _ <- Either.cond(altitudes.forall(_.isFinite), (), "'altitudes_ft' has a non-finite value")
      _ <- Either.cond(
        altitudes.zip(altitudes.drop(1)).forall(_ < _),
        (),
        "'altitudes_ft' is not strictly ascending"
      )
      tables <- kinds.foldLeft[Either[String, Map[FrameKind, Vector[Array[Double]]]]](Right(Map.empty)) {
        case (acc, (key, kind)) =>
          for {
            done <- acc
            rows <- c.downField("tables").downField(key).as[Vector[Vector[Double]]].left.map(e =>
              s"bad or missing 'tables.$key': ${e.message}"
            )
            _ <- Either.cond(
              rows.size == altitudes.size,
              (),
              s"tables.$key has ${rows.size} rows for ${altitudes.size} altitudes"
            )
            _ <- rows.zipWithIndex.foldLeft[Either[String, Unit]](Right(())) { case (ok, (row, a)) =>
              ok.flatMap(_ => checkRow(s"tables.$key[$a]", row))
            }
          } yield done + (kind -> rows.map(_.toArray))
      }
    } yield new EdrModel(name, trainedAt, tag, altitudes, tables)
  }

  private def checkRow(where: String, row: Vector[Double]): Either[String, Unit] =
    if (row.size != entries) Left(s"$where has ${row.size} entries, expected $entries")
    else if (row.exists(v => !v.isFinite || v < 0 || v > maxEdr)) Left(s"$where has a value outside 0 to $maxEdr")
    else if (row.zip(row.drop(1)).exists { case (a, b) => b < a }) Left(s"$where is not non-decreasing")
    else Right(())
}
