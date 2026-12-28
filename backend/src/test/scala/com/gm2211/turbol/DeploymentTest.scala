/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol

import com.gm2211.turbol.util.BaseTest
import io.circe.Json
import io.circe.yaml.parser.parse

import java.nio.file.{Files, Path, Paths}
import scala.jdk.CollectionConverters.*

/** The repository's deployment files: what Render builds, and when GitHub Actions run. */
class DeploymentTest extends BaseTest {
  private def repoRoot: Path =
    Iterator
      .iterate(Paths.get("").toAbsolutePath)(_.getParent)
      .takeWhile(_ != null)
      .find(p => Files.isDirectory(p.resolve("openspec")))
      .getOrElse(sys.error("can't find the repository root"))

  private def yaml(path: Path): Json = parse(Files.readString(path)).fold(e => fail(s"$path: $e"), identity)

  test("deployment/render-free-plan: render.yaml deploys the Dockerfile and Postgres on the free plan, on develop") {
    val render = yaml(repoRoot.resolve("render.yaml")).hcursor
    val service = render.downField("services").downArray
    service.get[String]("type") shouldBe Right("web")
    service.get[String]("runtime") shouldBe Right("docker")
    service.get[String]("plan") shouldBe Right("free")
    service.get[String]("branch") shouldBe Right("develop")
    service.get[Boolean]("autoDeploy") shouldBe Right(true)
    val dockerfile = service.get[String]("dockerfilePath").fold(e => fail(e.message), identity)
    Files.exists(repoRoot.resolve(dockerfile)) shouldBe true
    render.downField("databases").downArray.get[String]("plan") shouldBe Right("free")
  }

  test("deployment/ci-disabled: every GitHub Actions workflow runs only on manual dispatch") {
    val workflows = Files
      .list(repoRoot.resolve(".github/workflows"))
      .iterator()
      .asScala
      .filter(p => p.toString.endsWith(".yml") || p.toString.endsWith(".yaml"))
      .toVector
    workflows should not be empty
    workflows.foreach { file =>
      val on = yaml(file).hcursor.downField("on").focus.getOrElse(fail(s"$file has no triggers"))
      // `on:` may name one trigger, list several, or map each to its settings.
      val triggers = on.asString.map(Seq(_))
        .orElse(on.asArray.map(_.flatMap(_.asString)))
        .orElse(on.asObject.map(_.keys.toSeq))
        .getOrElse(Seq.empty)
      withClue(file.getFileName.toString)(triggers shouldBe Seq("workflow_dispatch"))
    }
  }
}
