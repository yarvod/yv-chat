<template>
  <div class="conversation-skeleton" aria-hidden="true">
    <div v-for="row in 6" :key="row" class="conversation-skeleton__row">
      <i />
      <span><b /><b /></span>
    </div>
  </div>
</template>
