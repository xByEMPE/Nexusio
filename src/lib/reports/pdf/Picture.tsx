import { Image, Text, View } from "@react-pdf/renderer";
import type { ComponentProps } from "react";
import { s } from "./theme";

type BoxStyle = Exclude<ComponentProps<typeof View>["style"], undefined | unknown[]>;

function format(buf: Buffer): "png" | "jpg" {
  return buf[0] === 0x89 && buf[1] === 0x50 ? "png" : "jpg";
}

/** Imagen ajustada (contain) a su caja, o el marcador «Imagen no disponible». */
export function Picture({ data, missing, style }: { data: Buffer | null; missing: string; style: BoxStyle }) {
  if (!data) {
    return (
      <View style={[s.placeholder, style]}>
        <Text style={s.placeholderText}>{missing}</Text>
      </View>
    );
  }
  return (
    <View style={[{ position: "relative" }, style]}>
      {/* Absoluta: la caja la dimensiona el layout, nunca el tamaño intrínseco de la imagen. */}
      <Image
        src={{ data, format: format(data) }}
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, objectFit: "contain" }}
      />
    </View>
  );
}

export function imageSource(data: Buffer) {
  return { data, format: format(data) };
}
