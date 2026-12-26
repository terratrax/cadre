import React from 'react';
import type { CameraSetup, LightingSetup } from '@/src/types/shoot';

interface LightingDiagramProps {
  lighting: LightingSetup;
  camera: CameraSetup;
  compact?: boolean;
}

export const LightingDiagram: React.FC<LightingDiagramProps> = ({
  lighting,
  camera,
  compact = false,
}) => {
  const cx = 120;
  const cy = 78;
  const radius = 58;

  // Angle 0° = directly in front of subject (bottom where camera sits).
  // Negative angle = camera-left, Positive angle = camera-right.
  const rad = ((lighting.keyAngleDeg + 90) * Math.PI) / 180;
  const keyX = cx + Math.cos(rad) * radius;
  const keyY = cy + Math.sin(rad) * radius;

  const refAngle = lighting.reflectorAngleDeg ?? (lighting.keyAngleDeg < 0 ? 55 : -55);
  const refRad = ((refAngle + 90) * Math.PI) / 180;
  const refX = cx + Math.cos(refRad) * (radius - 4);
  const refY = cy + Math.sin(refRad) * (radius - 4);

  const camX = cx;
  const camY = cy + radius + 4;

  return (
    <div className="w-full">
      <div className="relative overflow-hidden rounded-xl border border-[#262624] bg-[#0E0E0D] p-3">
        <svg
          viewBox="0 0 240 164"
          className={`mx-auto w-full ${compact ? 'max-h-[132px]' : 'max-h-[176px]'}`}
          role="img"
          aria-label={`Top-down studio lighting plan: ${lighting.keyLightLabel}, camera at ${camera.distanceMeters} meters`}
        >
          {/* Subtle floor distance rings */}
          <circle cx={cx} cy={cy} r={32} fill="none" stroke="#262624" strokeDasharray="3 3" />
          <circle cx={cx} cy={cy} r={58} fill="none" stroke="#262624" />

          {/* Light cone from Key Light to Subject */}
          <line
            x1={keyX}
            y1={keyY}
            x2={cx}
            y2={cy}
            stroke="#F59E0B"
            strokeOpacity="0.45"
            strokeWidth="1.5"
            strokeDasharray="4 3"
          />

          {/* Camera sightline */}
          <line
            x1={camX}
            y1={camY - 8}
            x2={cx}
            y2={cy + 12}
            stroke="#F5F3EF"
            strokeOpacity="0.28"
            strokeWidth="1.2"
          />

          {/* Optional bounce / reflector */}
          {lighting.hasReflector && (
            <g>
              <line
                x1={refX}
                y1={refY}
                x2={cx}
                y2={cy}
                stroke="#9E9A93"
                strokeOpacity="0.25"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <circle cx={refX} cy={refY} r={5.5} fill="#F5F3EF" fillOpacity="0.85" />
              <text
                x={refX + (refX >= cx ? 10 : -10)}
                y={refY + 3}
                textAnchor={refX >= cx ? 'start' : 'end'}
                fill="#9E9A93"
                fontSize="8.5"
                fontFamily="IBM Plex Mono, monospace"
              >
                FILL
              </text>
            </g>
          )}

          {/* Key Light / Window source */}
          <g>
            <circle cx={keyX} cy={keyY} r={11} fill="#F59E0B" fillOpacity="0.16" />
            <circle cx={keyX} cy={keyY} r={5.5} fill="#F59E0B" />
            <text
              x={keyX + (keyX < cx ? -12 : 12)}
              y={keyY + 3}
              textAnchor={keyX < cx ? 'end' : 'start'}
              fill="#F59E0B"
              fontSize="8.5"
              fontFamily="IBM Plex Mono, monospace"
            >
              KEY {Math.abs(lighting.keyAngleDeg)}°
            </text>
          </g>

          {/* Subject (Top-down shoulders + head) */}
          <g>
            <ellipse cx={cx} cy={cy} rx={15} ry={7.5} fill="#1C1C1B" stroke="#F5F3EF" strokeWidth="1.4" />
            <circle cx={cx} cy={cy} r={5.5} fill="#F5F3EF" />
            <text
              x={cx}
              y={cy - 14}
              textAnchor="middle"
              fill="#9E9A93"
              fontSize="8.5"
              fontFamily="IBM Plex Mono, monospace"
            >
              SUBJECT
            </text>
          </g>

          {/* Phone / Camera position */}
          <g>
            <rect
              x={camX - 11}
              y={camY - 6}
              width={22}
              height={11}
              rx={2.5}
              fill="#1C1C1B"
              stroke="#E03E2D"
              strokeWidth="1.5"
            />
            <circle cx={camX} cy={camY - 0.5} r={2.2} fill="#E03E2D" />
            <text
              x={camX + 18}
              y={camY + 3}
              textAnchor="start"
              fill="#F5F3EF"
              fontSize="8.5"
              fontFamily="IBM Plex Mono, monospace"
            >
              PHONE · {camera.distanceMeters.toFixed(1)}m
            </text>
          </g>
        </svg>
      </div>
    </div>
  );
};
