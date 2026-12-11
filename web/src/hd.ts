import * as THREE from "three";

// A trial of a sharper, less retro look (?hd=1): textures as they're drawn rather than shrunk onto
// a small palette, full resolution with no colour grade, soft shade in corners and a glow round
// bright things. For comparing pictures only; nothing here goes over the network.
export const HD = new URLSearchParams(location.search).get("hd") === "1";
/** Which parts of the trial are on (?hdparts=tex,ao,bloom; all of them if not given). */
const parts = new URLSearchParams(location.search).get("hdparts")?.split(",");
export const hdPart = (p: string) => HD && (!parts || parts.includes(p));


// Fine grain and bumps on every textured surface, worked out from where the surface is in the
// world, so it holds still as you move and never repeats; it fades out with distance, where it
// would only shimmer.
if (hdPart("grain")) {
  const C = THREE.ShaderChunk, L = THREE.ShaderLib.lambert;
  C.common += `
varying vec3 vHdWorld;
float hdHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float hdNoise( vec3 x ) { vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( hdHash( i ), hdHash( i + vec3( 1, 0, 0 ) ), f.x ), mix( hdHash( i + vec3( 0, 1, 0 ) ), hdHash( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( hdHash( i + vec3( 0, 0, 1 ) ), hdHash( i + vec3( 1, 0, 1 ) ), f.x ), mix( hdHash( i + vec3( 0, 1, 1 ) ), hdHash( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }
float hdDetail( vec3 p ) { return 0.45 * hdNoise( p * 7.0 ) + 0.33 * hdNoise( p * 23.0 ) + 0.22 * hdNoise( p * 71.0 ); }
`;
  C.project_vertex = C.project_vertex.replace("mvPosition = modelViewMatrix * mvPosition;", "vHdWorld = ( modelMatrix * mvPosition ).xyz;\n\tmvPosition = modelViewMatrix * mvPosition;");
  L.fragmentShader = L.fragmentShader
    .replace("#include <map_fragment>", `#include <map_fragment>
	float hdD = 0.5, hdFade = 0.0;
	#ifdef USE_MAP
	// (dark, smooth things keep clean: glass and paintwork are drawn into the same textures as stone)
	hdFade = ( 1.0 - smoothstep( 20.0, 60.0, length( vViewPosition ) ) ) * smoothstep( 0.12, 0.4, dot( diffuseColor.rgb, vec3( 0.3, 0.6, 0.1 ) ) );
	if ( hdFade > 0.0 ) hdD = hdDetail( vHdWorld );
	diffuseColor.rgb *= 1.0 + ( hdD - 0.5 ) * 0.3 * hdFade;
	#endif`)
    .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
	#ifdef USE_MAP
	if ( hdFade > 0.0 ) {
		vec3 hdSx = dFdx( - vViewPosition ), hdSy = dFdy( - vViewPosition );
		float hdH = hdD * 0.018, hdHx = dFdx( hdH ), hdHy = dFdy( hdH );
		vec3 hdR1 = cross( hdSy, normal ), hdR2 = cross( normal, hdSx );
		float hdDet = dot( hdSx, hdR1 );
		normal = normalize( abs( hdDet ) * normal - sign( hdDet ) * ( hdHx * hdR1 + hdHy * hdR2 ) * hdFade );
	}
	#endif`);
}
