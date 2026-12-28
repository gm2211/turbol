/*
 * Copyright 2020 Giulio Mecocci
 *
 * All rights reserved.
 */

package com.gm2211.turbol.util

import java.lang.reflect.Field

/**
 * Reads a private field, so a test can seed a service's cache (what the network would have answered) or look at what it
 * left there. Scala may prefix a private val's field name with its class, so the name is matched by its end.
 */
object Reflect {
  def field[T](target: AnyRef, name: String): T = {
    def declared(c: Class[?]): Seq[Field] =
      if (c == null) Seq.empty else c.getDeclaredFields.toSeq ++ declared(c.getSuperclass)
    val fields = declared(target.getClass)
    val found = fields
      .find(_.getName == name)
      .orElse(fields.find(_.getName.endsWith("$$" + name)))
      .getOrElse(sys.error(s"no field $name among ${fields.map(_.getName).mkString(", ")}"))
    found.setAccessible(true)
    found.get(target).asInstanceOf[T]
  }
}
