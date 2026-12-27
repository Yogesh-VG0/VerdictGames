// An epoch changes on reservation, before any source write. Changing this
// binding requires a reviewed build and an empty previous-epoch data cache.
export const epoch = 4;
export const visibilityExclusions = '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d';
export const catalogueRevision = epoch + '.' + visibilityExclusions;
