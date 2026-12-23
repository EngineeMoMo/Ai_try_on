<script setup lang="ts">
import { onLaunch } from '@dcloudio/uni-app'
import { wardrobe } from './stores/wardrobe'

onLaunch(() => { void wardrobe.initialize() })
</script>

<style lang="css">
@import './styles/tokens.css';
@import './styles/app.css';
</style>
