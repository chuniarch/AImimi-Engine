// exp(i * angle), with angle expressed as quarterTurns * pi/2 + residual.
// On [-pi/4, pi/4] the first omitted Taylor terms are below 3e-8.
// Compute the cosine and sine series together to keep both compute passes consistent.
vec2 phaseRotation(float quarterTurns, float residual) {
  float x2 = residual * residual;
  vec2 series = vec2(1.0 / 40320.0, 1.0 / 362880.0);
  series = vec2(-1.0 / 720.0, -1.0 / 5040.0) + x2 * series;
  series = vec2(1.0 / 24.0, 1.0 / 120.0) + x2 * series;
  series = vec2(-0.5, -1.0 / 6.0) + x2 * series;
  vec2 rotation = vec2(1.0, residual) * (1.0 + x2 * series);

  if (mod(quarterTurns, 2.0) == 1.0) rotation = vec2(-rotation.y, rotation.x);
  return mod(quarterTurns, 4.0) >= 2.0 ? -rotation : rotation;
}
