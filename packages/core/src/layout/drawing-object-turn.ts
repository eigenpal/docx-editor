// The turn that a drawn shape or group publishes, for its line room, its hit box, and its frame.

/** The parts of a drawing projection or record that hold the turn of its shape or group. */
export interface TurnedObject {
  readonly vectorShape?: Readonly<{ rotationDegrees?: number }> | null;
  readonly groupPicture?: Readonly<{ groupRotationDegrees?: number }> | null;
}

/**
 * The clockwise turn of a shape or a group in degrees, or undefined for an upright one: the
 * `a:xfrm/@rot` of the shape (CT_Transform2D, ECMA-376 Part 1, 20.1.7.6) or of the group
 * (CT_GroupTransform2D, 20.1.7.5). A group that holds only pictures has no vector shape, so its
 * pictures carry the turn.
 */
export function objectTurnDegrees(drawing: TurnedObject): number | undefined {
  return drawing.vectorShape?.rotationDegrees || drawing.groupPicture?.groupRotationDegrees;
}
