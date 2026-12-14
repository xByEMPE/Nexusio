import { Circle, G, Line, Path, Svg, Text, View } from "@react-pdf/renderer";
import { COLORS, PAGE, s } from "./theme";

/** Caja de la silueta (unidades del viewBox). */
export const W = 500;
export const H = 64;
const ROOT_X = 12;
const TIP_X = 490;
const AXIS_Y = 31;

/**
 * Silueta de pala raíz → punta. Borde de ataque arriba, casi recto; borde de salida abajo con la cuerda
 * máxima hacia el 20 % del largo, afinándose hasta la punta.
 */
export const SILHOUETTE = [
  `M ${ROOT_X} 22`,
  "C 60 20, 120 17, 200 19",
  "L 484 28",
  "Q 494 31, 484 34",
  "L 200 41",
  "C 150 45, 118 54, 96 54",
  "C 66 54, 40 44, " + `${ROOT_X} 40`,
  "Z",
].join(" ");

/** Posición 0..1 del daño a lo largo de la pala, o null si falta el radio o la longitud. */
export function guideFraction(radiusM: number | null, bladeLengthM: number | null): number | null {
  if (radiusM === null || bladeLengthM === null || bladeLengthM <= 0) return null;
  return Math.min(1, Math.max(0, radiusM / bladeLengthM));
}

export function BladeGuide({
  radiusM,
  bladeLengthM,
  color,
  rootLabel,
  tipLabel,
  caption,
}: {
  radiusM: number | null;
  bladeLengthM: number | null;
  color: string;
  rootLabel: string;
  tipLabel: string;
  caption: string;
}) {
  const frac = guideFraction(radiusM, bladeLengthM);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <View wrap={false}>
      <Svg width="100%" height={H * ((PAGE.width - 2 * PAGE.marginX) / W)} viewBox={`0 0 ${W} ${H}`}>
        <Path d={SILHOUETTE} fill={COLORS.panelStrong} stroke={COLORS.accentMuted} strokeWidth={1} />
        <Line
          x1={ROOT_X}
          y1={AXIS_Y}
          x2={TIP_X}
          y2={AXIS_Y}
          stroke={COLORS.subtle}
          strokeWidth={0.6}
          strokeDasharray="4 3"
        />
        <G>
          {ticks.map((f) => {
            const x = ROOT_X + f * (TIP_X - ROOT_X);
            return <Line key={f} x1={x} y1={58} x2={x} y2={62} stroke={COLORS.subtle} strokeWidth={0.6} />;
          })}
          <Line x1={ROOT_X} y1={60} x2={TIP_X} y2={60} stroke={COLORS.rule} strokeWidth={0.6} />
        </G>
        {frac === null ? null : (
          <Circle cx={ROOT_X + frac * (TIP_X - ROOT_X)} cy={AXIS_Y} r={6.5} fill={color} stroke={COLORS.white} strokeWidth={1.5} />
        )}
      </Svg>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 1 }}>
        <Text style={[s.small, { fontWeight: 600 }]}>{rootLabel}</Text>
        <Text style={s.small}>{caption}</Text>
        <Text style={[s.small, { fontWeight: 600 }]}>{tipLabel}</Text>
      </View>
    </View>
  );
}
