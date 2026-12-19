[out:json][timeout:60];
(
  way["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|footway|cycleway|path|construction"](9.95,105.68,10.14,105.84);
);
out body;
>;
out skel qt;